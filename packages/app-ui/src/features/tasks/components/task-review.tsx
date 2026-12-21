import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiPaths, type MessageSendAck, type TaskDetailDto } from "@ateam/shared";
import { CheckIcon, ReplyIcon, CloseIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { directPairsKey, findAgentDirectPair, useDirectPairs } from "@/features/direct-pairs/hooks";
import { messagesKey } from "@/features/channels/message-cache-core";
import { getCurrentUserId } from "@/features/session/current-user";
import { api, ApiError } from "@/lib/api";
import { t, localeTag } from "@/lib/i18n";
import { routes, useNav } from "@/router";
import { useTaskHistory } from "../hooks/use-task-history";
import { taskDetailKey, taskHistoryKey } from "../model/task-detail";
import { MagicMark, playMagicMoment } from "../message-delegation/magic-moment";
import type { LineReference } from "./task-detail-files";
import { useTaskPrivateWorkTarget } from "./task-private-work";

type Notice = { event: string; user: string; agent: string; id: string; body: string };
type Draft = { event: string; agentId: string; reason: string };

export function TaskReview({
  detail,
  disabled,
  reference,
  onClear,
  onInteracting,
}: {
  detail: TaskDetailDto;
  disabled: boolean;
  reference?: LineReference | null;
  onClear?: () => void;
  onInteracting?: (active: boolean) => void;
}) {
  const history = useTaskHistory(detail.id);
  const target = useTaskPrivateWorkTarget(detail);
  const nav = useNav();
  const qc = useQueryClient();
  const pairs = useDirectPairs();
  const anchor = useRef<HTMLElement>(null);
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const entries = history.data ?? [];
  const head = entries[0];
  const version =
    (head && "review_version" in head.meta ? head.meta.review_version : null) ?? head?.id;
  const records =
    (head && "delivery_records" in head.meta ? head.meta.delivery_records : null) ?? [];
  const report = head && "submission_report" in head.meta ? head.meta.submission_report : undefined;
  const decision = head && "review_of" in head.meta ? head.meta.review_of : null;
  const pending = head && "pending_notice" in head.meta ? head.meta.pending_notice : null;
  const failed =
    pending &&
    decision &&
    sent !== decision &&
    pending.user === getCurrentUserId() &&
    pending.agent === target?.agentId &&
    target.canMessage &&
    detail.status === "in_progress"
      ? { ...pending, event: decision }
      : null;
  const reviewing = detail.status === "in_review";
  const reviewed =
    head &&
    "review_of" in head.meta &&
    head.meta.review_of &&
    head.meta.task_status === detail.status;
  const current =
    head?.meta.task_status === detail.status &&
    "task_assignee" in head.meta &&
    head.meta.task_assignee?.id === detail.assignee?.id &&
    head.meta.task_assignee?.type === detail.assignee?.type &&
    head.meta.task_title === detail.title;
  const round = entries.filter(
    (e) => e.meta.subtype === "task_status" && e.meta.task_status === "in_review",
  ).length;
  const mismatch = !!draft && (draft.event !== version || draft.agentId !== target?.agentId);
  const busy = disabled || saving;
  const input = useRef<HTMLTextAreaElement>(null);
  const lastRef = useRef<LineReference | null>(null);
  const live = reviewing && current && !history.isError;
  useEffect(() => {
    if (!reference) {
      lastRef.current = null;
      return;
    }
    if (
      lastRef.current === reference ||
      !live ||
      !version ||
      !target?.canMessage ||
      saving ||
      mismatch
    )
      return;
    lastRef.current = reference;
    setDraft((current) => current ?? { event: version, agentId: target.agentId, reason: "" });
    input.current?.focus();
  }, [reference, version, live, target?.canMessage, target?.agentId, saving, mismatch]);
  useEffect(() => {
    onInteracting?.(saving || Boolean(draft && live && !mismatch));
    return () => onInteracting?.(false);
  }, [saving, live, mismatch, !!draft, onInteracting]);
  const discard = () => {
    setDraft(null);
    onClear?.();
  };
  const line = reference
    ? reference.path +
      " · " +
      t(reference.side === "old" ? "teamWork.reviewLineBefore" : "teamWork.reviewLineAfter", {
        number: reference.number,
      })
    : "";

  if (!report && !records.length && !reviewing && !reviewed && !failed && !saving && !error)
    return null;
  function refresh() {
    for (const queryKey of [
      taskDetailKey(detail.id),
      taskHistoryKey(detail.id),
      ["tasks"],
      ["message-delegations"],
      ...(target ? [["workspaces", target.workspaceId, "team-activity"]] : []),
    ])
      void qc.invalidateQueries({ queryKey });
  }
  async function notify(notice: Notice) {
    if (getCurrentUserId() !== notice.user || notice.agent !== target?.agentId) return;
    const pair = findAgentDirectPair(pairs, notice.agent);
    const path = pair
      ? apiPaths.channelMessages(pair.conversation_id)
      : apiPaths.agentDirectMessages(notice.agent);
    try {
      const ack = await api<MessageSendAck>(path, {
        method: "POST",
        body: JSON.stringify({
          task_id: detail.id,
          content: notice.body,
          client_message_id: notice.id,
        }),
      });
      if (getCurrentUserId() !== notice.user || notice.agent !== target?.agentId) return;
      void qc.invalidateQueries({ queryKey: directPairsKey });
      void qc.invalidateQueries({ queryKey: messagesKey(ack.message.conversation_id) });
      void qc.invalidateQueries({ queryKey: taskHistoryKey(detail.id) });
      setSent(notice.event);
    } catch {
      refresh();
    }
  }
  async function decide(status: "done" | "in_progress", message?: string) {
    const user = getCurrentUserId();
    if (
      !user ||
      lock.current ||
      busy ||
      !current ||
      mismatch ||
      history.isError ||
      !head ||
      !reviewing
    )
      return;
    if (message && (!target?.canMessage || (reference && reference.recipient !== target.agentId)))
      return;
    const notice =
      target?.canMessage && message
        ? {
            user,
            event: version!,
            id: crypto.randomUUID(),
            agent: target.agentId,
            body: t("tasks.reviewBody", {
              number: detail.task_number,
              reason: line ? line + "\n" + message : message,
            }),
          }
        : null;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      await api(`/api/tasks/${encodeURIComponent(detail.id)}/review`, {
        method: "POST",
        body: JSON.stringify({
          status,
          review_of: version,
          ...(notice ? { notice: { agent: notice.agent, id: notice.id, body: notice.body } } : {}),
        }),
      });
      if (user !== getCurrentUserId()) return;
      if (anchor.current) playMagicMoment(anchor.current, status === "done" ? "finish" : "meteor");
      discard();
      if (notice) {
        await notify(notice);
      }
    } catch (e) {
      setError(
        t(e instanceof ApiError && e.status === 409 ? "tasks.reviewStale" : "tasks.reviewFailure"),
      );
    } finally {
      if (user === getCurrentUserId()) refresh();
      lock.current = false;
      setSaving(false);
    }
  }
  const retry = async () => {
    if (lock.current || !failed) return;
    lock.current = true;
    setSaving(true);
    try {
      await notify(failed);
    } finally {
      setSaving(false);
      lock.current = false;
    }
  };
  return (
    <section
      ref={anchor}
      data-task-review
      data-composing={!!draft && live && !mismatch}
      className="tw-review-band flex flex-col gap-2"
      aria-busy={saving}
    >
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
      {report && (
        <details className="tw-retained" open={reviewing}>
          <summary>{t("teamWork.botArtifact")}</summary>
          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{report.body}</p>
        </details>
      )}
      {records.length > 0 && (
        <details className="tw-retained">
          <summary>{t("tasks.retainedRecords", { count: records.length })}</summary>
          <ul>
            {records.map((record) => (
              <li key={record.fingerprint + record.at}>
                <span>
                  {t(record.kind === "commit" ? "tasks.savedCommit" : "tasks.savedFile")} ·{" "}
                  {new Date(record.at).toLocaleString(localeTag)}
                </span>
                <div dir="auto">{record.title}</div>
                <code title={record.fingerprint}>{record.fingerprint.slice(0, 12)}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
      {failed && !saving && (
        <div role="alert">
          {t("tasks.reviewRetry")}{" "}
          <Button
            size="xs"
            variant="outline"
            disabled={busy || failed.user !== getCurrentUserId()}
            onClick={() => void retry()}
          >
            {t("tasks.reviewResend")}
          </Button>
        </div>
      )}
      {reviewing ? (
        history.isPending ? (
          <span>{t("common.loading")}</span>
        ) : history.isError || !current || mismatch || error ? (
          <div>
            {!error && t("tasks.reviewStale")}{" "}
            <Button
              size="xs"
              variant="soft"
              disabled={busy}
              onClick={() => {
                discard();
                setError("");
                refresh();
              }}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <>
            <strong className="rv-round flex items-center gap-2">
              <MagicMark />
              {t("tasks.reviewRound", {
                round: Math.max(round, 1),
                time: new Date(head.createdAt).toLocaleString(localeTag),
              })}
            </strong>
            {draft && target ? (
              <>
                {line && (
                  <div className="rv-reference">
                    <span dir="auto">{line}</span>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={t("teamWork.clearTarget")}
                      onClick={onClear}
                    >
                      <CloseIcon aria-hidden />
                    </button>
                  </div>
                )}
                <textarea
                  ref={input}
                  autoFocus
                  value={draft.reason}
                  maxLength={2000}
                  disabled={busy}
                  placeholder={t("tasks.reviewReason", { agent: target.agentName })}
                  aria-label={t("tasks.reviewReason", { agent: target.agentName })}
                  className="focus-outline min-h-20 w-full rounded-(--control-radius) bg-bg-primary border border-border-subtle p-2"
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                      e.stopPropagation();
                      e.preventDefault();
                      if (!busy) discard();
                    }
                  }}
                  onChange={(e) => setDraft({ ...draft, reason: e.target.value })}
                />
                <div className="rv-decisions flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={busy || !draft.reason.trim()}
                    onClick={() => void decide("in_progress", draft.reason.trim())}
                  >
                    {t("tasks.reviewNotify", { agent: target.agentName })}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !!draft.reason.trim()}
                    onClick={() => void decide("in_progress")}
                  >
                    {t("tasks.reviewSkip")}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={discard}>
                    {t("common.cancel")}
                  </Button>
                </div>
              </>
            ) : (
              <div className="rv-decisions flex flex-wrap gap-2">
                {report?.available === false && (
                  <span role="alert">
                    {t("ui.tasks") === "任务"
                      ? "附件版本已失效，请退回补交"
                      : "An attachment has changed. Request a new report."}
                  </span>
                )}
                <Button
                  size="sm"
                  disabled={busy || !!failed || report?.available === false}
                  onClick={() => void decide("done")}
                >
                  <CheckIcon aria-hidden className="size-4" />
                  {t("tasks.reviewPass")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !!failed}
                  onClick={() =>
                    target?.canMessage
                      ? setDraft({ event: version!, agentId: target.agentId, reason: "" })
                      : void decide("in_progress")
                  }
                >
                  <ReplyIcon aria-hidden className="size-4" />
                  {t(target?.canMessage ? "tasks.reviewReturn" : "tasks.reviewSkip")}
                </Button>
              </div>
            )}
          </>
        )
      ) : (
        reviewed &&
        !failed && (
          <div role="status" className="flex flex-wrap gap-2 items-center justify-between">
            <strong>
              {t(
                detail.status === "done"
                  ? "tasks.reviewPassed"
                  : sent && sent === decision
                    ? "tasks.reviewSent"
                    : "tasks.reviewReturned",
              )}
            </strong>
            {target && detail.status === "done" && (
              <Button
                size="xs"
                variant="soft"
                onClick={() =>
                  nav.go(
                    routes.work() +
                      "?" +
                      new URLSearchParams({
                        project: target.workspaceId,
                        view: "rules",
                        channel: target.channelId,
                        source: target.agentId,
                        example: String(detail.task_number),
                        fromTask: detail.id,
                      }),
                  )
                }
              >
                {t("tasks.reviewRule")}
              </Button>
            )}
          </div>
        )
      )}
    </section>
  );
}
