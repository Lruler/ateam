import { useQueryClient } from "@tanstack/react-query";
import { apiPaths } from "@ateam/shared";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { api } from "@/lib/api";
import { copy } from "@/features/workspaces/delivery-model";
import { StepEditor, type Step } from "../message-delegation/step-editor";
import { canDispatch } from "../message-delegation/draft";
import { useCallback, useEffect, useRef, useState } from "react";
import { SpinnerIcon } from "@/icons";
import { TASK_CONTENT_MAX_LEN, TASK_TITLE_MAX_LEN } from "@ateam/shared";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CreateTaskChannelPicker } from "@/features/tasks/components/create-task-channel-picker";
import { createTaskErrorMessage } from "@/features/tasks/model/create-task-error";
import { useCreateTask } from "@/features/tasks/hooks/hooks";
import type { TaskDestination } from "../model/task-destinations";
import { t } from "@/lib/i18n";

/**
 * The values the create form yields. The owner turns these into the create
 * request — this component never speaks the wire contract itself, so the
 * human create route/DTO can land independently (invariant #9).
 */
export interface CreateTaskFormValues {
  workflow?: { key: string; steps: Step[]; lead?: string };
  title: string;
  /** Empty string when the optional description is left blank. */
  body: string;
  /** The conversation the task belongs to — a member channel id in the `pick`
   *  target, or the pair conversation in the `locked` target. */
  conversationId: string;
}

/** Global boards require an explicit destination. A direct conversation stays locked. */
export type CreateTaskTarget =
  | { kind: "pick"; channelOptions: TaskDestination[]; defaultChannelId: string | null }
  | { kind: "locked"; conversationId: string };

export interface CreateTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where the task will be created — see {@link CreateTaskTarget}. */
  target: CreateTaskTarget;
  /** Owner performs the create and any post-success navigation. Resolve to let
   *  the dialog close + reset; reject to keep it open and surface the message. */
  onSubmit: (values: CreateTaskFormValues) => Promise<void>;
}

export function CreateTaskDialog({
  open,
  onOpenChange,
  target,
  onSubmit,
}: CreateTaskDialogProps): JSX.Element {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [channelId, setChannelId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // In a locked target the pair conversation IS the destination — the local
  // channelId state and its picker exist only in the `pick` target.
  const locked = target.kind === "locked";
  const defaultChannelId = target.kind === "pick" ? target.defaultChannelId : null;
  // The conversation the create will target: fixed to the pair in a locked
  // context, the actor's channel pick otherwise.
  const selected =
    target.kind === "pick" ? target.channelOptions.find((c) => c.id === channelId) : undefined;
  const conversationId = target.kind === "locked" ? target.conversationId : (selected?.id ?? "");

  // Reset ONLY on the closed→open transition — never while the dialog is up.
  // `defaultChannelId` (and the option list behind it) can settle asynchronously
  // after open; keying a full reset on it would wipe a draft the actor is mid-way
  // through typing. So we gate on the actual open edge via a ref, not on the prop.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      resetPlan();
      setTitle("");
      setBody("");
      setChannelId(defaultChannelId ?? "");
      setSubmitting(false);
      setError(null);
    }
    wasOpen.current = open;
  }, [open, defaultChannelId]);

  // Backfill the default channel if it arrives AFTER open and the actor hasn't
  // picked one yet. Only ever fills an empty selection — it never overwrites a
  // channel the actor already chose. Inert in a locked target (no picker,
  // `defaultChannelId` is null).
  useEffect(() => {
    if (open && channelId === "" && defaultChannelId) {
      setChannelId(defaultChannelId);
    }
  }, [open, channelId, defaultChannelId]);

  const group = open && target.kind === "pick" && selected?.group === "workspace";
  const members = useConversationMembers(group ? conversationId : null);
  const directory = useAgents({ enabled: group });
  const memberIds = new Set(
    members.members.flatMap((m) => (m.kind === "agent" ? [m.agent_id] : [])),
  );
  const agents = (directory.data ?? []).filter((a) => memberIds.has(a.id));
  const [mode, setMode] = useState<"plain" | "assign" | "steps" | "lead">("plain");
  const [agent, select] = useState("");
  const [steps, change] = useState<Step[]>([]);
  const submission = useRef({ signature: "", key: "" });
  const coordinated = group && mode !== "plain";
  const canSubmit =
    title.trim().length > 0 &&
    conversationId !== "" &&
    (!coordinated ||
      (!members.readError &&
        members.status === "resolved" &&
        (mode === "steps" ? canDispatch(steps, memberIds) : memberIds.has(agent))));
  function resetPlan() {
    setMode("plain");
    select("");
    change([]);
    submission.current = { signature: "", key: "" };
  }

  const submit = async (): Promise<void> => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const values: CreateTaskFormValues = { title: title.trim(), body, conversationId };
      if (coordinated) {
        const signature = JSON.stringify([values, mode, agent, steps]);
        if (signature !== submission.current.signature)
          submission.current = { signature, key: crypto.randomUUID() };
        values.workflow = {
          key: submission.current.key,
          lead: mode === "lead" ? agent : undefined,
          steps:
            mode === "steps"
              ? steps.map((s) => ({ ...s, title: s.title.trim() }))
              : [{ step_id: "work", title: values.title, agent_id: agent }],
        };
      }
      await onSubmit(values);
    } catch (e) {
      // Failure PRESERVES the draft: show the error and stay open, never reset
      // or close. A rejected create is an expected path here — the picker lists
      // member channels, but the target may be closed (server rejects with a
      // typed `conversation_closed`), and the actor must be able to retarget
      // without retyping. Do not "simplify" this to close-on-catch.
      setError(e instanceof Error ? e.message : t("tasks.theTaskCouldNot"));
      setSubmitting(false);
      return;
    }
    // Success is the ONLY path that closes; the open→false transition lets the
    // reset effect clear the draft for next time.
    setSubmitting(false);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={
          mode === "steps" ? "task-create-dialog max-w-2xl" : "task-create-dialog max-w-lg"
        }
      >
        <DialogHeader>
          <DialogTitle>{t("tasks.newTask")}</DialogTitle>
        </DialogHeader>

        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {locked ? null : (
            <div className="flex flex-col gap-1.5">
              <Label required>{copy("交给谁", "Send to")}</Label>
              <CreateTaskChannelPicker
                channelOptions={target.channelOptions}
                value={channelId}
                onChange={(id) => {
                  setChannelId(id);
                  resetPlan();
                }}
              />
              {selected && (
                <span role="status" className="text-xs text-text-secondary">
                  {selected.group === "direct"
                    ? copy(
                        `仅在与 ${selected.label} 的私聊中发布`,
                        `Only in your direct chat with ${selected.label}`,
                      )
                    : copy(
                        `${selected.sublabel ?? ""} · ${selected.label}，按会话权限可见`,
                        `${selected.sublabel ?? ""} · ${selected.label}, visible to conversation readers`,
                      )}
                </span>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-task-title" required>
              {t("tasks.title")}
            </Label>
            <Input
              id="create-task-title"
              autoFocus={locked}
              value={title}
              maxLength={TASK_TITLE_MAX_LEN}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-task-body">{t("tasks.description")}</Label>
            <Textarea
              id="create-task-body"
              // Two more visible rows than the shared 80px floor (~3 lines) —
              // that default felt cramped for a task body (shiki 2026-07-30).
              // Only the initial height changes; the content cap and form
              // behaviour are untouched.
              rows={5}
              value={body}
              maxLength={TASK_CONTENT_MAX_LEN}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>

          {group && (agents.length > 0 || coordinated) && (
            <fieldset className="flex min-w-0 flex-col gap-3" disabled={submitting}>
              <Label>{copy("执行方式", "Execution")}</Label>
              <div className="auto-tabs">
                {(
                  [
                    ["plain", copy("仅创建", "Task only")],
                    ["assign", copy("指定负责人", "Assign")],
                    ["steps", copy("按步骤协作", "Steps")],
                    ["lead", copy("交给 Lead", "Ask Lead")],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={key === mode}
                    onClick={() => {
                      setMode(key);
                      const id = agent || agents[0]?.id || "";
                      select(id);
                      if (key === "steps" && !steps.length)
                        change([
                          { step_id: crypto.randomUUID(), title: title.trim(), agent_id: id },
                        ]);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {(mode === "assign" || mode === "lead") && (
                <select
                  aria-label={copy("选择 Agent", "Select agent")}
                  className="w-full bg-base border border-border-subtle rounded-lg p-2 text-sm"
                  value={agent}
                  onChange={(e) => select(e.target.value)}
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.display_name || a.name}
                    </option>
                  ))}
                </select>
              )}
              {mode === "steps" && <StepEditor agents={agents} steps={steps} onChange={change} />}
              {coordinated && (
                <small className="text-text-secondary">
                  {mode === "lead"
                    ? copy(
                        "将目标发到所选群聊，由 Lead 拆分任务。",
                        "Send this goal to the group for Lead planning.",
                      )
                    : copy(
                        "将目标和步骤发到所选群聊，仅启动一次。",
                        "Share the goal and steps in this group and run once.",
                      )}
                </small>
              )}
            </fieldset>
          )}
          {error ? <p className="text-xs text-error">{error}</p> : null}

          <DialogFooter className="task-create-actions">
            <Button
              type="button"
              variant="cancel"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="gap-2"
              disabled={!canSubmit || submitting}
            >
              {submitting ? <SpinnerIcon className="size-4 animate-spin" /> : null}
              {coordinated ? copy("发起任务", "Start task") : t("tasks.createTask")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Bind the create form to the mutation. Returns the `onSubmit` the dialog
 * expects: map the form values to the wire input (an empty description is
 * OMITTED, not sent as ""), then create. On success the dialog closes and
 * `useCreateTask`'s `['tasks']` invalidation refreshes the board in
 * place — the actor stays where they were; the new task is NOT opened in a
 * detail modal (shiki 2026-07-30). A rejection is RE-THROWN as an Error carrying
 * manual copy (`createTaskErrorMessage`, classified on the typed `code`) — the
 * dialog catches it, keeps the draft, and shows the message.
 */
export function useCreateTaskSubmit(): (values: CreateTaskFormValues) => Promise<void> {
  const createTask = useCreateTask();
  const qc = useQueryClient();
  return useCallback(
    async (values: CreateTaskFormValues): Promise<void> => {
      const workflow = values.workflow;
      if (workflow) {
        const content = [values.title, values.body.trim()].filter(Boolean).join("\n\n");
        try {
          if (workflow.lead)
            await api(apiPaths.channelLeadRequest(values.conversationId, workflow.lead), {
              method: "POST",
              body: JSON.stringify({ content, client_message_id: workflow.key }),
            });
          else
            await api("/api/channels/" + encodeURIComponent(values.conversationId) + "/workflows", {
              method: "POST",
              body: JSON.stringify({ content, key: workflow.key, assignments: workflow.steps }),
            });
          void qc.invalidateQueries({ queryKey: ["tasks"] });
          void qc.invalidateQueries({
            queryKey: ["workspaces"],
            predicate: (q) => q.queryKey[2] === "team-activity",
          });
        } catch (err) {
          throw new Error(
            workflow.lead ? t("conversationShell.leadRequestFailed") : createTaskErrorMessage(err),
          );
        }
        return;
      }
      const body = values.body.trim();
      try {
        await createTask.mutateAsync({
          title: values.title,
          conversation_id: values.conversationId,
          ...(body ? { body: values.body } : {}),
        });
      } catch (err) {
        throw new Error(createTaskErrorMessage(err));
      }
    },
    [createTask, qc],
  );
}
