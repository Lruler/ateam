import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  ProjectDmEvidenceSchema,
  type MessageSendAck,
  type TaskDetailDto,
} from "@ateam/shared";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAgents } from "@/features/agents/hooks/hooks";
import { taskHistoryKey } from "../model/task-detail";
import { messagesKey } from "@/features/channels/message-cache-core";
import { directPairsKey, findAgentDirectPair, useDirectPairs } from "@/features/direct-pairs/hooks";
import {
  clearComposerDraft,
  patchComposerDraftText,
  readComposerDraft,
} from "@/features/messages/composer-draft-cache";
import { getCurrentUserId } from "@/features/session/current-user";
import { useWorkspaces } from "@/features/workspaces/hooks";
import { ProjectDiffContent, recordedDiff } from "@/features/workspaces/project-file-diff";
import { DirectMessageIcon, LinkIcon, MoreIcon } from "@/icons";
import { api, ApiError } from "@/lib/api";
import { localeTag, t } from "@/lib/i18n";
import { routes, useNav } from "@/router";

type Target = {
  taskId: string;
  taskLabel: string;
  canMessage: boolean;
  agentId: string;
  agentName: string;
  workspaceId: string;
  channelId: string;
};

type TaskPrivateActionProps = {
  detail: TaskDetailDto;
  disabled: boolean;
};

export function useTaskPrivateWorkTarget(detail: TaskDetailDto): Target | null {
  const workspaceId = detail.place.kind === "workspace" ? detail.place.workspace_id : null;
  const agent = detail.assignee?.type === "agent" ? detail.assignee : null;
  const workspace = useWorkspaces({ enabled: Boolean(workspaceId && agent) }).data?.find(
    (item) => item.id === workspaceId,
  );
  const pairs = useDirectPairs();
  const directory = useAgents({ enabled: Boolean(workspaceId && agent) });
  if (!workspaceId || !agent || !workspace || workspace.owner_agent_id !== null) return null;
  const pair = findAgentDirectPair(pairs, agent.id);
  const actor = directory.data?.find((item) => item.id === agent.id);
  return {
    // A conversation-scoped runtime may only continue an existing writable pair.
    canMessage: pair ? !pair.read_only : actor?.session_scope === "agent",
    taskId: detail.id,
    taskLabel: `#${detail.task_number} ${detail.title}`,
    agentId: agent.id,
    agentName: agent.name,
    workspaceId,
    channelId: detail.place.conversation_id,
  };
}

export function TaskPrivateMessageAction({ detail, disabled }: TaskPrivateActionProps) {
  const target = useTaskPrivateWorkTarget(detail);
  if (!target?.canMessage) return null;
  return (
    <TaskMessageForm
      key={JSON.stringify([target.taskId, target.agentId])}
      target={target}
      disabled={disabled}
    />
  );
}

export function TaskPrivateEvidenceAction({ detail, disabled }: TaskPrivateActionProps) {
  const target = useTaskPrivateWorkTarget(detail);
  if (!target) return null;
  return (
    <TaskEvidenceDialog
      key={JSON.stringify([target.taskId, target.agentId])}
      target={target}
      disabled={disabled}
    />
  );
}

export function TaskPrivateWork({ detail, disabled }: TaskPrivateActionProps) {
  const target = useTaskPrivateWorkTarget(detail);
  if (!target) return null;
  const key = JSON.stringify([target.taskId, target.agentId]);
  return (
    <div className="flex flex-wrap gap-2">
      {target.canMessage && (
        <TaskMessageForm key={`message:${key}`} target={target} disabled={disabled} />
      )}
      <TaskEvidenceDialog key={`evidence:${key}`} target={target} disabled={disabled} />
    </div>
  );
}

function TaskMessageForm({ target, disabled }: { target: Target; disabled: boolean }) {
  const draftKey = JSON.stringify([
    "task-message",
    getCurrentUserId(),
    target.taskId,
    target.agentId,
  ]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => readComposerDraft(draftKey)?.text ?? "");
  const inputId = useId();
  const pairs = useDirectPairs();
  const qc = useQueryClient();
  const nav = useNav();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const attempt = useRef<{ path: string; userId: string; id: string } | null>(null);
  const send = useMutation({
    mutationFn: ({ path, id, content }: { path: string; id: string; content: string }) =>
      api<MessageSendAck>(path, {
        method: "POST",
        body: JSON.stringify({ content, task_id: target.taskId, client_message_id: id }),
      }),
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    const userId = getCurrentUserId();
    if (!content || !userId || send.isPending) return;
    const pair = findAgentDirectPair(pairs, target.agentId);
    if (attempt.current?.userId !== userId) {
      attempt.current = {
        id: crypto.randomUUID(),
        userId,
        path: pair
          ? apiPaths.channelMessages(pair.conversation_id)
          : apiPaths.agentDirectMessages(target.agentId),
      };
    }
    try {
      const ack = await send.mutateAsync({ ...attempt.current, content });
      if (getCurrentUserId() !== userId) return;
      const conversation = ack.message.conversation_id;
      void qc.invalidateQueries({ queryKey: directPairsKey });
      void qc.invalidateQueries({ queryKey: messagesKey(conversation) });
      if (readComposerDraft(draftKey)?.text === draft) clearComposerDraft(draftKey);
      if (!mounted.current) return;
      setOpen(false);
      setDraft("");
      attempt.current = null;
      nav.go(routes.chatDirect(conversation));
    } catch {
      // Preserve the draft and the message identity for a retry.
    }
  }

  return (
    <div className={open ? "w-full" : "min-w-0 max-w-full"}>
      {!open ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 min-w-0 max-w-full gap-1.5 px-2"
          disabled={disabled}
          onClick={() => setOpen(true)}
          data-task-private-message
        >
          <DirectMessageIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">
            {t("tasks.messageTaskAssignee", { agent: target.agentName })}
          </span>
        </Button>
      ) : (
        <form
          onSubmit={(event) => void submit(event)}
          className="flex flex-col gap-2 w-full py-2"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              if (!send.isPending) setOpen(false);
            }
          }}
        >
          <p className="text-xs text-text-muted">
            {t("tasks.taskMessageContext", { task: target.taskLabel, agent: target.agentName })}
          </p>
          <label className="sr-only" htmlFor={inputId}>
            {t("tasks.taskMessage")}
          </label>
          <textarea
            autoFocus
            id={inputId}
            className="min-h-28 w-full resize-y rounded-(--control-radius) border border-border-subtle bg-bg-primary px-3 py-2 text-sm focus-outline"
            value={draft}
            disabled={send.isPending}
            onChange={(event) => {
              attempt.current = null;
              send.reset();
              const text = event.target.value;
              patchComposerDraftText(draftKey, text, event.target.selectionStart);
              setDraft(text);
            }}
          />
          {send.isError && (
            <p className="text-sm text-error" role="alert">
              {t(
                send.error instanceof ApiError &&
                  (send.error.status === 403 || send.error.status === 404)
                  ? "tasks.taskContextUnavailable"
                  : "tasks.taskMessageFailed",
              )}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={send.isPending}
              onClick={() => setOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={send.isPending || !draft.trim()}>
              {t("messages.send")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function TaskEvidenceDialog({ target, disabled }: { target: Target; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <AppDropdownMenu
        modal={false}
        side="top"
        trigger={
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-text-secondary"
            aria-label={t("taskPage.moreFileActions")}
            data-task-file-menu
            disabled={disabled}
          >
            <MoreIcon className="size-4" aria-hidden />
          </Button>
        }
        onCloseAutoFocus={(event) => {
          if (openingDialog.current) {
            event.preventDefault();
            openingDialog.current = false;
          }
        }}
      >
        <AppDropdownMenuItem
          icon={<LinkIcon className="size-3.5" aria-hidden />}
          disabled={disabled}
          onSelect={() => {
            openingDialog.current = true;
            setOpen(true);
          }}
        >
          {t("tasks.linkPrivateWork")}
        </AppDropdownMenuItem>
      </AppDropdownMenu>
      {open && (
        <TaskEvidencePicker
          target={target}
          onClose={() => setOpen(false)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </Dialog>
  );
}

function TaskEvidencePicker({
  target,
  onClose,
  onCloseAutoFocus,
}: {
  target: Target;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const qc = useQueryClient();
  const path = apiPaths.projectTaskDmEvidence(target.workspaceId, target.taskId);
  const evidence = useQuery({
    queryKey: ["channels", target.channelId, "task-dm-evidence", target.taskId, target.agentId],
    queryFn: async ({ signal }) => ProjectDmEvidenceSchema.parse(await api(path, { signal })),
    gcTime: 0,
    retry: false,
  });
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const changes = evidence.data?.changes ?? [];
  const commits = evidence.data?.commits ?? [];
  const save = useMutation({
    mutationFn: () =>
      api(path, {
        method: "POST",
        body: JSON.stringify({
          change_ids: changes.filter((item) => selection.has(item.id)).map((item) => item.id),
          commit_ids: commits.filter((item) => selection.has(item.id)).map((item) => item.id),
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: taskHistoryKey(target.taskId) });
      void qc.invalidateQueries({ queryKey: ["workspaces", target.workspaceId, "team-activity"] });
      onClose();
    },
  });
  const entries = [
    ...changes.map((item) => ({
      id: item.id,
      label: item.path,
      at: item.at,
      kind: t(`projects.change_${item.kind}`),
      diff: recordedDiff(item),
    })),
    ...commits.map((item) => ({
      id: item.id,
      label: item.title,
      at: item.at,
      kind: t("projects.timelineCommit"),
      diff: undefined,
    })),
  ].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const selectedCount = entries.filter((item) => selection.has(item.id)).length;
  const formatTime = new Intl.DateTimeFormat(localeTag, {
    dateStyle: "short",
    timeStyle: "medium",
  });
  return (
    <DialogContent className="max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader className="pr-8">
        <DialogTitle>{t("tasks.linkPrivateWork")}</DialogTitle>
        <DialogDescription>{target.taskLabel}</DialogDescription>
      </DialogHeader>
      {evidence.isPending ? (
        <p role="status" className="text-sm text-text-muted">
          {t("common.loading")}
        </p>
      ) : evidence.isError ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-error">
            {t("tasks.privateWorkUnavailable")}
          </p>
          <Button size="sm" variant="outline" onClick={() => void evidence.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <p className="text-sm text-text-muted">{t("tasks.noPrivateWork")}</p>
      ) : (
        <ul className="max-h-[48vh] divide-y divide-border-subtle overflow-auto overscroll-contain">
          {entries.map((entry) => (
            <li key={entry.id} className="py-2">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  className="mt-1 shrink-0"
                  checked={selection.has(entry.id)}
                  disabled={save.isPending}
                  onChange={(event) => {
                    const next = new Set(selection);
                    if (event.target.checked) next.add(entry.id);
                    else next.delete(entry.id);
                    setSelection(next);
                    save.reset();
                  }}
                />
                <span className="min-w-0">
                  <span dir="auto" className="block text-sm break-all">
                    {entry.label}
                  </span>
                  <span className="text-xs text-text-muted">
                    {entry.kind} · {formatTime.format(entry.at)}
                  </span>
                </span>
              </label>
              {entry.diff && (
                <details className="ml-7 mt-1">
                  <summary className="cursor-pointer text-xs text-text-secondary">
                    {t("projects.timelineDiff")}
                  </summary>
                  <ProjectDiffContent split={false} source={entry.diff} />
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {save.isError && (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-error">
            {t("tasks.linkPrivateWorkFailed")}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={evidence.isFetching}
            onClick={() => {
              save.reset();
              void evidence.refetch();
            }}
          >
            {t("common.retry")}
          </Button>
        </div>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={evidence.isError || evidence.isFetching || save.isPending || !selectedCount}
          onClick={() => save.mutate()}
        >
          {t("tasks.linkPrivateWork")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
