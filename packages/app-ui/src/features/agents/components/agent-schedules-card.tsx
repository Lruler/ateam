import { useEffect, useState } from "react";
import { CancelledIcon, ClockIcon, RepeatIcon, ScheduledIcon, TimerIcon } from "@/icons";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import type { ScheduleDto, ScheduleListStatusFilter, ScheduleStatus } from "@ateam/shared";
import { toast } from "@/lib/toast";
import { useNav } from "@/router";
import { useConversationIdentity } from "@/features/conversations/conversation-identity";
import { useCancelAgentSchedule } from "../hooks/hooks";
import { t, locale } from "@/lib/i18n";

import "./agent-schedules-card.css";

dayjs.extend(relativeTime);

export type CardFilter = ScheduleListStatusFilter | "issues";
const statusFilters = (): Array<{ value: CardFilter; label: string }> => [
  { value: "active", label: t("agents.active") },
  { value: "issues", label: t("agents.scheduleIssues") },
  { value: "all", label: t("agents.all") },
  { value: "done", label: t("agents.done") },
  { value: "cancelled", label: t("agents.cancelled2") },
  { value: "failed", label: t("agents.failed2") },
];

const scheduleStatusLabels = {
  pending: "agents.schedulePending",
  firing: "agents.scheduleFiring",
  done: "agents.done",
  cancelled: "agents.cancelled2",
  failed: "agents.failed2",
} as const satisfies Record<ScheduleStatus, string>;

export function scheduleProblem(row: ScheduleDto) {
  if (row.status === "cancelled") return null;
  if (row.status === "failed") return row.failure_reason || t("agents.failed2");
  return row.consecutive_failure_count > 0 ? row.last_failure_reason || t("agents.failed2") : null;
}
export function ScheduleItem({ row, agentId }: { row: ScheduleDto; agentId: string }): JSX.Element {
  const cancel = useCancelAgentSchedule(agentId);
  const problem = scheduleProblem(row);
  const cancellable = row.status === "pending" || row.status === "firing";

  return (
    <li className="schedule-card">
      <div className="schedule-title text-sm font-medium text-text-primary" title={row.title}>
        {row.title}
      </div>
      {cancellable && (
        <button
          type="button"
          onClick={() => cancel.mutate(row.id)}
          disabled={cancel.isPending}
          className="schedule-action schedule-cancel focus-outline"
          aria-label={t("agents.cancelSchedule")}
          title={t("agents.cancelSchedule")}
        >
          <CancelledIcon className="size-4" aria-hidden />
        </button>
      )}
      <div className="schedule-metadata">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="sr-only">{t("agents.scheduleStatus")} </span>
          <span
            className="schedule-status-dot"
            data-status={problem ? "failed" : row.status}
            aria-hidden
          />
          {problem && row.status === "done"
            ? t("agents.scheduleEndedFailure")
            : t(scheduleStatusLabels[row.status])}
        </span>
        {row.status === "pending" && (
          <time
            className="inline-flex min-w-0 items-center gap-1.5"
            dateTime={dayjs(row.next_fire_at).toISOString()}
            title={dayjs(row.next_fire_at).format("YYYY-MM-DD HH:mm")}
          >
            <ClockIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="sr-only">{t("agents.nextTrigger")} </span>
            {dayjs(row.next_fire_at).fromNow()}
          </time>
        )}
        <ScheduleTiming row={row} />
        <ScheduleTarget label={row.target_label} conversationId={row.target_conversation_id} />
      </div>
      {problem && (
        <div className="schedule-metadata text-error" role="status">
          <span>
            {t("agents.wakeFailures", { count: Math.max(row.consecutive_failure_count || 0, 1) })} ·{" "}
            {problem}
          </span>
          {row.last_failure_at != null && (
            <time dateTime={dayjs(row.last_failure_at).toISOString()}>
              {dayjs(row.last_failure_at).format("MM-DD HH:mm")}
            </time>
          )}
        </div>
      )}
      {cancel.isError && cancellable && (
        <div className="schedule-metadata" role="alert">
          <span className="text-error">{t("agents.cancelFailed")}</span>
          <button
            className="focus-outline"
            type="button"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(row.id)}
          >
            {t("common.retry")}
          </button>
        </div>
      )}
    </li>
  );
}

function ScheduleTiming({ row }: { row: ScheduleDto }): JSX.Element {
  const spec = row.spec;
  const Icon =
    spec.kind === "once" ? ScheduledIcon : spec.kind === "interval" ? TimerIcon : RepeatIcon;
  const timing =
    spec.kind === "once"
      ? dayjs(spec.fire_at).format("YYYY-MM-DD HH:mm")
      : spec.kind === "interval"
        ? locale === "zh" && spec.every_seconds % 3600 === 0
          ? spec.every_seconds === 3600
            ? "每小时"
            : spec.every_seconds % 86400 === 0
              ? "每 " + spec.every_seconds / 86400 + " 天"
              : "每 " + spec.every_seconds / 3600 + " 小时"
          : t("agents.scheduleEverySeconds", { seconds: spec.every_seconds })
        : spec.expression;
  const type = t(spec.kind === "once" ? "agents.scheduleOnce" : "agents.scheduleRecurring");

  return (
    <span
      className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5"
      title={[type, timing, spec.kind === "cron" ? spec.timezone : null, formatFiredCount(row)]
        .filter(Boolean)
        .join("\n")}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">{type} </span>
      <span className="min-w-0 break-all">{timing}</span>
      {spec.kind === "cron" && <span className="min-w-0 break-all">{spec.timezone}</span>}
    </span>
  );
}

function ScheduleTarget({
  label,
  conversationId,
}: {
  label: string;
  conversationId: string;
}): JSX.Element {
  const [requested, setRequested] = useState(false);
  const resolution = useConversationIdentity(requested ? conversationId : null);
  const { toChannel, toDirect } = useNav();

  // The schedule label does not grant access to its target. Resolve only on click.
  useEffect(() => {
    if (!requested || resolution.status === "loading") {
      return;
    }

    setRequested(false);
    if (resolution.status !== "resolved") {
      toast.error(t("agents.conversationUnavailable"));
      return;
    }

    const identity = resolution.identity;
    if (identity.placement === "workspace") {
      toChannel(identity.ref.workspace_id, identity.ref.id);
    } else {
      toDirect(identity.pair.conversation_id);
    }
  }, [requested, resolution, toChannel, toDirect]);

  return (
    <button
      type="button"
      className="min-w-0 max-w-full truncate text-text-secondary underline-offset-2 hover:text-text-primary hover:underline focus-outline disabled:opacity-50"
      onClick={() => setRequested(true)}
      disabled={requested}
      title={label}
      aria-label={t("agents.openTarget", { target: label })}
    >
      {label}
    </button>
  );
}

export function formatFiredCount(row: ScheduleDto): string {
  const fired = row.fired_count;
  if (row.spec.kind === "once") {
    // A `once` row's capacity is always 1, even when the DTO leaves
    // `max_occurrences` null.
    return `${fired} / 1 fired`;
  }
  if (row.max_occurrences != null) {
    return `${fired} / ${row.max_occurrences} fired`;
  }
  return `${fired} / ∞ fired`;
}

export function ScheduleFilters({
  value,
  onChange,
}: {
  value: CardFilter;
  onChange: (next: CardFilter) => void;
}): JSX.Element {
  return (
    <div className="schedule-filters" role="group" aria-label={t("agents.scheduleStatus")}>
      {statusFilters().map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          aria-pressed={opt.value === value}
          className="focus-outline"
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
