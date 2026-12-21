import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  messageContentExceedsLimit,
  type AttachmentDto,
  type MessageDto,
} from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { Button } from "@/components/ui/button";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentHomeChat } from "@/features/agents/hooks/use-agent-home-chat";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { createLogicalSend, type LogicalSend } from "@/features/channels/logical-send";
import { useSendMessage } from "@/features/channels/send-message";
import { messagesKey } from "@/features/channels/message-cache-core";
import { getCurrentUserId } from "@/features/session/current-user";
import { ArrowRightIcon, CheckIcon, CloseIcon } from "@/icons";
import { apiUpload, deleteAttachmentBestEffort, fetchAttachmentBytes } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useNav } from "@/router";
import { useDirectPairsList, useInitiateDirectMessage } from "./hooks";
import {
  handoffAttachments,
  handoffCandidates,
  handoffContent,
  isPrivateRecipient,
} from "./handoff";
import "./private-handoff.css";

type FilePick = { file: File; label: string };
type Preview = {
  agentId: string;
  name: string;
  content: string;
  files: FilePick[];
  home: { workspaceId: string; conversationId: string } | null;
  clientId: string;
};
type Receipt = { name: string; workspaceId?: string; conversationId: string };

export type HandoffState =
  | { source: MessageDto; receipt?: never }
  | { source?: never; receipt: Receipt };

// Keep the preview outside virtualized rows. After sending, retain only the
// recipient and a route to the destination conversation.
export function PrivateHandoff({
  state,
  setState,
  peerId,
}: {
  state: HandoffState;
  setState: (state: HandoffState | null) => void;
  peerId: string | null;
}) {
  const nav = useNav();
  const viewer = getCurrentUserId();
  if (!viewer) return null;
  if (state.source)
    return (
      <HandoffPanel
        key={state.source.id}
        source={state.source}
        peerId={peerId}
        viewer={viewer}
        close={() => setState(null)}
        complete={(receipt) => setState({ receipt })}
      />
    );
  const { receipt } = state;
  return (
    <div className="handoff-receipt" role="status">
      <CheckIcon className="size-4 text-accent" aria-hidden />
      <span dir="auto">{t("messages.handoffSent", { name: receipt.name })}</span>
      <button
        type="button"
        className="focus-outline text-accent"
        onClick={() =>
          receipt.workspaceId
            ? nav.toChannel(receipt.workspaceId, receipt.conversationId)
            : nav.toDirect(receipt.conversationId)
        }
      >
        {t("messages.handoffChat")}
      </button>
      <button
        type="button"
        className="focus-outline"
        aria-label={t("common.close")}
        onClick={() => setState(null)}
      >
        <CloseIcon className="size-4" aria-hidden />
      </button>
    </div>
  );
}

function HandoffPanel({
  source,
  peerId,
  viewer,
  close,
  complete,
}: {
  source: MessageDto;
  peerId: string | null;
  viewer: string;
  close: () => void;
  complete: (r: Receipt) => void;
}) {
  const agents = useAgents({ scope: "owned" });
  const pairs = useDirectPairsList();
  const qc = useQueryClient();
  const [target, choose] = useState("");
  const [note, setNote] = useState("");
  const [include, setInclude] = useState(!!source.content.trim());
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [preview]);
  const pending = useRef<{
    logical: LogicalSend;
    attachments: (AttachmentDto & { label: string })[];
  }>();
  const existing = pairs.data?.direct_pairs ?? [];
  const counterpart = existing.find(
    (pair) => pair.conversation_id === source.conversation_id,
  )?.counterpart;
  const candidates = handoffCandidates(
    agents.data ?? [],
    viewer,
    peerId ?? (counterpart?.kind === "agent" ? counterpart.id : null),
  );
  const avatars = useAgentAvatarObjectUrls(candidates);
  const agent = candidates.find((a) => a.id === target);
  const name = agent?.display_name || agent?.name || "";
  const useHome = agent?.session_scope === "conversation";
  const home = useAgentHomeChat(useHome ? target : null);
  const channel = home.chat?.conversationId ?? null;
  const roster = useConversationMembers(channel);
  const direct = useInitiateDirectMessage({ kind: "agent", id: target });
  const sendHome = useSendMessage(channel);
  const pair = existing.find((p) => p.counterpart.kind === "agent" && p.counterpart.id === target);
  const resolving = home.pending || (!!channel && roster.status === "loading" && !roster.readError);
  const available =
    !!agent &&
    !agents.isError &&
    !pairs.isError &&
    !!pairs.data &&
    (useHome
      ? !!channel &&
        roster.status === "resolved" &&
        !roster.readError &&
        isPrivateRecipient(roster.members, viewer, target)
      : agent.session_scope === "agent" && !pair?.read_only);
  const attachments = source.attachments ?? [];
  const content = handoffContent(source.content, include, note);
  const tooLong = messageContentExceedsLimit(content);
  const stale =
    !!preview &&
    (preview.agentId !== target ||
      preview.name !== name ||
      (preview.home?.conversationId ?? null) !== channel);
  const blocked = !available || busy || stale || tooLong || (!content && !selected.size);

  async function review() {
    if (lock.current || blocked || viewer !== getCurrentUserId()) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      // Snapshot the chosen bytes before confirmation. A later attachment
      // revision cannot silently change the contents of a confirmed transfer.
      const files = await Promise.all(
        handoffAttachments(attachments, selected).map(async ({ attachment, label }) => {
          const { bytes, contentType } = await fetchAttachmentBytes(attachment.id);
          return {
            file: new File([bytes.slice().buffer], attachment.filename, { type: contentType }),
            label,
          };
        }),
      );
      if (viewer === getCurrentUserId())
        setPreview({
          agentId: target,
          name,
          content,
          files,
          home: home.chat,
          clientId: crypto.randomUUID(),
        });
    } catch {
      setError(t("messages.handoffPrepareFailed"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (lock.current || !preview || blocked || viewer !== getCurrentUserId()) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      let ack;
      if (preview.home) {
        const { conversationId } = preview.home;
        // Each file needs a new attachment belonging to the destination.
        // Retain these ids and the logical send after an uncertain response.
        const attempt = (pending.current ??= {
          logical: createLogicalSend(conversationId, null),
          attachments: [],
        });
        for (const { file, label } of preview.files.slice(attempt.attachments.length)) {
          if (viewer !== getCurrentUserId()) return;
          const form = new FormData();
          form.append("file", file, file.name);
          const dto = await apiUpload<AttachmentDto>(
            apiPaths.channelAttachments(conversationId),
            form,
          );
          attempt.attachments.push({ ...dto, label });
        }
        if (viewer !== getCurrentUserId()) return;
        ack = await sendHome.mutateAsync({
          content: preview.content,
          logicalSend: attempt.logical,
          attachments: attempt.attachments,
        });
      } else {
        ack = await direct.mutateAsync({
          content: preview.content,
          client_message_id: preview.clientId,
          attachments: preview.files,
        });
      }
      if (viewer !== getCurrentUserId()) return;
      const conversationId = ack.message.conversation_id;
      void qc.invalidateQueries({ queryKey: messagesKey(conversationId) });
      complete({ name: preview.name, conversationId, workspaceId: preview.home?.workspaceId });
    } catch {
      setError(t("messages.handoffFailed"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function discardPreview() {
    if (lock.current) return;
    const attempt = pending.current;
    if (attempt && !attempt.logical.prepared && viewer === getCurrentUserId()) {
      for (const file of attempt.attachments) void deleteAttachmentBestEffort(file.id);
    }
    pending.current = undefined;
    setPreview(null);
    setError("");
  }
  const unavailable =
    agents.isError || pairs.isError || stale || (target && !resolving && !available);
  return (
    <section
      className="private-handoff"
      aria-label={t("messages.handoff")}
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          if (!busy) {
            discardPreview();
            if (!preview) close();
          }
        }
      }}
    >
      <header>
        <h3 ref={heading} tabIndex={-1} className="font-semibold outline-none">
          {preview ? t("messages.handoffReview", { name: preview.name }) : t("messages.handoff")}
        </h3>
        <button
          disabled={busy}
          className="focus-outline"
          type="button"
          aria-label={t("common.close")}
          onClick={() => {
            discardPreview();
            close();
          }}
        >
          <CloseIcon className="size-4" aria-hidden />
        </button>
      </header>
      <div className="handoff-scroll">
        {preview ? (
          <>
            <div className="handoff-text" dir="auto">
              {preview.content || t("messages.handoffNoText")}
            </div>
            {preview.files.map(({ file, label }) => (
              <div className="handoff-file" key={label}>
                {label} · {file.name}
              </div>
            ))}
          </>
        ) : (
          <>
            <div className="handoff-people" role="group" aria-label={t("messages.handoffTarget")}>
              {agents.isPending || pairs.isPending
                ? t("common.loading")
                : !candidates.length && !agents.isError
                  ? t("messages.handoffNoAgent")
                  : null}
              {candidates.map((a) => (
                <button
                  type="button"
                  className="focus-outline"
                  disabled={busy}
                  key={a.id}
                  aria-pressed={a.id === target}
                  onClick={() => {
                    choose(a.id);
                    setError("");
                  }}
                >
                  <AgentAvatar runtime={a.runtime} alt="" avatarObjectUrl={avatars.get(a.id)} />
                  <span dir="auto">{a.display_name || a.name}</span>
                  {a.id === target && <CheckIcon className="size-3.5" aria-hidden />}
                </button>
              ))}
            </div>
            <textarea
              disabled={busy}
              rows={2}
              value={note}
              placeholder={t("messages.handoffNote")}
              aria-label={t("messages.handoffNote")}
              onChange={(e) => setNote(e.target.value)}
            />
            {source.content.trim() && (
              <label>
                <input
                  type="checkbox"
                  checked={include}
                  disabled={busy}
                  onChange={(e) => setInclude(e.target.checked)}
                />
                <span>
                  <b>{t("messages.handoffSource")}</b>
                  <span className="handoff-excerpt" dir="auto">
                    {source.content}
                  </span>
                </span>
              </label>
            )}
            {attachments.map((file) => (
              <label key={file.id}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selected.has(file.id)}
                  onChange={() => {
                    const next = new Set(selected);
                    if (next.has(file.id)) next.delete(file.id);
                    else next.add(file.id);
                    setSelected(next);
                  }}
                />
                <span dir="auto">{file.filename}</span>
              </label>
            ))}
          </>
        )}
      </div>
      {(error || unavailable || tooLong) && (
        <p role="alert" className="text-error">
          {error || t(tooLong ? "messages.handoffTooLong" : "messages.handoffUnavailable")}
        </p>
      )}
      <footer>
        <Button
          type="button"
          variant="neutral"
          size="sm"
          disabled={busy}
          onClick={() => {
            discardPreview();
            if (!preview) close();
          }}
        >
          {t(preview ? "common.back" : "common.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={blocked}
          onClick={(event) => {
            // Preview and confirm share a position. A double click is one intent.
            if (event.detail > 1) return;
            if (preview) void confirm();
            else void review();
          }}
        >
          {busy
            ? t("common.loading")
            : preview
              ? t("messages.handoffTo", { name: preview.name })
              : t("messages.handoffPreview")}
          {!preview && <ArrowRightIcon className="size-3.5" aria-hidden />}
        </Button>
      </footer>
    </section>
  );
}
