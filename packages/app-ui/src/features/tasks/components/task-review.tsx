import "./task-review.css";
import { copy } from "@/features/workspaces/delivery-model";
import { reviewEvidence } from "../model/review-evidence";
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
  missingReference = false,
  onClear,
  onInteracting,
}: {
  detail: TaskDetailDto;
  disabled: boolean;
  reference?: LineReference | null;
  missingReference?: boolean;
  onClear?: () => void;
  onInteracting?: (active: boolean) => void;
}) {
  const history = useTaskHistory(detail.id);
  const projectTarget = useTaskPrivateWorkTarget(detail);
  const nav = useNav();
  const qc = useQueryClient();
  const pairs = useDirectPairs();
  const direct =
    detail.place.kind === "direct_pair"
      ? pairs.find((p) => p.conversation_id === detail.place.conversation_id && !p.read_only)
      : undefined;
  const target =
    projectTarget ??
    (direct &&
    direct.counterpart.status === "active" &&
    direct.counterpart.kind === "agent" &&
    detail.assignee?.type === "agent" &&
    detail.assignee.id === direct.counterpart.id
      ? { agentId: detail.assignee.id, agentName: detail.assignee.name, canMessage: true }
      : null);
  const [selection, select] = useState<{ version: string; items: number[] }>({
    version: "",
    items: [],
  });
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
  const prior = head && "prior_report" in head.meta ? head.meta.prior_report : undefined;
  const waiting = head && "waiting_tasks" in head.meta ? head.meta.waiting_tasks : undefined;
  const usage = head && "linked_usage" in head.meta ? head.meta.linked_usage : undefined;
  const evidence = reviewEvidence(report?.body ?? "", prior?.body, records);
  const selected = selection.version === version ? selection.items : [];
  const missing = evidence.flatMap((e, i) => (e.state === "missing" ? [i] : []));
  const chosen = selected.length ? selected : missing;
  const feedback =
    copy("请补充以下项目的验证记录", "Please provide evidence for these items") +
    String.fromCharCode(10) +
    chosen.map((index) => "• " + evidence[index]!.text).join(String.fromCharCode(10));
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
  const submission = entries.find(
    (e) => e.meta.subtype === "task_status" && e.meta.task_status === "in_review",
  );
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
    anchor.current?.scrollIntoView({ block: "nearest" });
    input.current?.focus();
  }, [reference, version, live, target?.canMessage, target?.agentId, saving, mismatch]);
  useEffect(() => {
    onInteracting?.(saving || Boolean(draft && live && !mismatch));
    return () => onInteracting?.(false);
  }, [saving, live, mismatch, !!draft, onInteracting]);
  const discard = () => {
    setDraft(null);
    select({ version: "", items: [] });
    onClear?.();
  };
  const line = reference
    ? reference.path +
      " · " +
      t(reference.side === "old" ? "teamWork.reviewLineBefore" : "teamWork.reviewLineAfter", {
        number: reference.number,
      })
    : "";

  if (
    detail.status !== "done" &&
    !report &&
    !records.length &&
    !reviewing &&
    !reviewed &&
    !failed &&
    !saving &&
    !error
  )
    return null;
  function refresh() {
    for (const queryKey of [
      taskDetailKey(detail.id),
      taskHistoryKey(detail.id),
      ["tasks"],
      ["message-delegations"],
      ...(target ? [["agents", target.agentId, "bot-index", getCurrentUserId()]] : []),
      ...(projectTarget ? [["workspaces", projectTarget.workspaceId, "team-activity"]] : []),
    ])
      void qc.invalidateQueries({ queryKey });
  }
  async function notify(notice: Notice) {
    if (getCurrentUserId() !== notice.user || notice.agent !== target?.agentId) return;
    const pair = direct ?? findAgentDirectPair(pairs, notice.agent);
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
      void qc.invalidateQueries({ queryKey: ["agents", notice.agent, "bot-index", notice.user] });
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
    if (
      message &&
      (missingReference ||
        !target?.canMessage ||
        (reference && reference.recipient !== target.agentId))
    )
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
      // Receipt deletion and message insertion share one transaction. Only a
      // still-current pending receipt authorizes replay with its original key.
      const latest = await history.refetch();
      const meta = latest.data?.[0]?.meta;
      const receipt = meta && "pending_notice" in meta ? meta.pending_notice : null;
      if (
        latest.isError ||
        !meta ||
        !("review_of" in meta) ||
        meta.review_of !== failed.event ||
        meta.task_status !== "in_progress" ||
        receipt?.id !== failed.id ||
        receipt.agent !== failed.agent ||
        receipt.user !== getCurrentUserId() ||
        receipt.body !== failed.body
      ) {
        setError(t(latest.isError ? "tasks.reviewFailure" : "tasks.reviewStale"));
        refresh();
        return;
      }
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
      {usage && (
        <div
          className="rv-round"
          title={copy(
            "只计算你明确关联此任务的请求，缓存已包含在输入中",
            "Only your explicitly linked turns. Input includes cache.",
          )}
        >
          ✧ {copy("关联用量", "Linked usage")} ·{" "}
          {usage.measured
            ? usage.tokens.toLocaleString(localeTag) + " tokens"
            : copy("未上报", "Not reported")}{" "}
          · {usage.measured}/{usage.turns} {copy("轮有记录", "turns measured")}
        </div>
      )}
      {reviewing && current && !mismatch && !history.isError && (
        <div className="rv-evidence">
          <div className="rv-title">
            <strong>{copy("本轮交付", "Submission")}</strong>
            <span>
              {submission && "actor" in submission.meta && submission.meta.actor.name
                ? copy("提交人 ", "Submitted by ") + submission.meta.actor.name + " · "
                : null}
              {records.length
                ? copy(`${records.length} 份留存记录`, `${records.length} saved records`)
                : report
                  ? copy("Agent 报告", "Agent report")
                  : copy("未附独立验证记录", "No separate evidence")}
            </span>
          </div>
          {prior && report && (
            <p>
              {prior.body === report.body
                ? copy("报告文字与上轮一致", "Report text unchanged")
                : copy("本轮报告已更新，可对照上轮原文", "Updated report · compare previous text")}
            </p>
          )}
          {evidence.length > 0 && !draft && (
            <div>
              {evidence.map((item, index) => (
                <label key={index} className="rv-check">
                  {target?.canMessage && (
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={selected.includes(index)}
                      aria-label={copy("选择退回项", "Request revision for") + " · " + item.text}
                      onChange={(event) =>
                        select({
                          version: version!,
                          items: event.target.checked
                            ? [...selected, index]
                            : selected.filter((i) => i !== index),
                        })
                      }
                    />
                  )}
                  <span dir="auto">{item.text}</span>
                  <small data-state={item.state}>
                    {item.change === "omitted"
                      ? copy("本轮未提及 · ", "Not addressed · ")
                      : item.change === "new"
                        ? copy("新增 · ", "New · ")
                        : item.change === "updated"
                          ? copy("更新 · ", "Changed · ")
                          : ""}
                    {item.state === "missing"
                      ? copy("未完成", "Open")
                      : item.state === "claimed"
                        ? copy("自述完成", "Reported")
                        : item.artifact?.kind === "commit"
                          ? copy("提交记录", "Commit")
                          : copy("文件记录", "File")}
                  </small>
                </label>
              ))}
            </div>
          )}
          {!!waiting?.length && (
            <p>
              {copy("通过后可继续检查依赖", "Recheck dependencies on approval")} ·{" "}
              {waiting.map((w) => "#" + w.number + " " + w.title).join("、")}
            </p>
          )}
          {draft && (
            <p>
              {copy("退回给", "Return to")} {target?.agentName} ·{" "}
              {copy(
                "反馈通过私聊发送，其他分支保持不变",
                "Private feedback · other branches stay unchanged",
              )}
            </p>
          )}
        </div>
      )}
      {prior && (
        <details className="tw-retained">
          <summary>{copy("上轮报告", "Previous report")}</summary>
          <p className="whitespace-pre-wrap break-words">{prior.body}</p>
        </details>
      )}
      {report && (
        <details className="tw-retained" open={reviewing && !evidence.length}>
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
      {!reviewing && error && <p role="alert">{error}</p>}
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
                time: new Date(
                  entries.find(
                    (e) => e.meta.subtype === "task_status" && e.meta.task_status === "in_review",
                  )?.createdAt ?? head.createdAt,
                ).toLocaleString(localeTag),
              })}
            </strong>
            {draft && target ? (
              <>
                {line && (
                  <div className="rv-reference">
                    <span dir="auto">{line}</span>
                    {missingReference && (
                      <span role="alert" className="text-error">
                        {t("tasks.reviewStale")}
                      </span>
                    )}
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
                  maxLength={Math.max(2000, draft.reason.length)}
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
                {draft.reason.length > 2000 && (
                  <p role="alert">
                    {copy(
                      "反馈超过 2,000 字，请精简后再发送",
                      "Shorten feedback to 2,000 characters",
                    )}
                  </p>
                )}
                <div className="rv-decisions flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={
                      busy || missingReference || !draft.reason.trim() || draft.reason.length > 2000
                    }
                    onClick={() => void decide("in_progress", draft.reason.trim())}
                  >
                    {t("tasks.reviewNotify", { agent: target.agentName })}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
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
                  disabled={busy || !!failed || selected.length > 0 || report?.available === false}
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
                      ? setDraft({
                          event: version!,
                          agentId: target.agentId,
                          reason: chosen.length ? feedback : "",
                        })
                      : void decide("in_progress")
                  }
                >
                  <ReplyIcon aria-hidden className="size-4" />
                  {target?.canMessage && chosen.length
                    ? (selected.length
                        ? copy("退回所选", "Return selected")
                        : copy("只退回缺项", "Return missing items")) +
                      " · " +
                      chosen.length
                    : t(target?.canMessage ? "tasks.reviewReturn" : "tasks.reviewSkip")}
                </Button>
              </div>
            )}
          </>
        )
      ) : (
        (reviewed || (detail.status === "done" && !!head && current)) &&
        !failed && (
          <div role="status" className="flex flex-wrap gap-2 items-center justify-between">
            <strong>
              {t(
                detail.status === "done"
                  ? reviewed
                    ? "tasks.reviewPassed"
                    : "tasks.done"
                  : sent && sent === decision
                    ? "tasks.reviewSent"
                    : "tasks.reviewReturned",
              )}
            </strong>
            {target && detail.status === "done" && head && !history.isError && (
              <Button
                size="xs"
                variant="soft"
                onClick={() =>
                  nav.go(
                    routes.work() +
                      "?" +
                      new URLSearchParams({
                        view: "rules",
                        compose: "1",
                        executor: target.agentId,
                        reuse: detail.id,
                        revision: head.id,
                        project: projectTarget?.workspaceId ?? "",
                      }),
                  )
                }
              >
                {copy("下次照这样做", "Repeat as automation")}
              </Button>
            )}
            {projectTarget && detail.status === "done" && (
              <Button
                size="xs"
                variant="soft"
                onClick={() =>
                  nav.go(
                    routes.work() +
                      "?" +
                      new URLSearchParams({
                        project: projectTarget.workspaceId,
                        view: "rules",
                        channel: projectTarget.channelId,
                        source: projectTarget.agentId,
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
