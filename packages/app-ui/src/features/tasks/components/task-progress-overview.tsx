import "./task-progress-overview.css";
import { useId } from "react";
import type { TaskStatus } from "@ateam/shared";
import { MagicMark } from "@/features/tasks/message-delegation/magic-moment";
import { t } from "@/lib/i18n";
import { useCoarsePointer } from "@/navigation/layout";
import { boardCountLabel, type BoardAuthority, type BoardCounts } from "../model/board-authority";

const STATUS_LABELS = {
  todo: "tasks.todo",
  in_progress: "tasks.inProgress",
  in_review: "tasks.inReview",
  done: "tasks.done",
  closed: "tasks.closed",
} as const satisfies Record<TaskStatus, string>;

export function TaskProgressOverview({
  counts,
  onFocusStatus,
  condensed = false,
}: {
  counts: BoardAuthority<BoardCounts>;
  onFocusStatus: (status: TaskStatus) => void;
  condensed?: boolean;
}) {
  const titleId = useId();
  const coarse = useCoarsePointer();
  const interactiveTrack = condensed && !coarse;
  const stages = (Object.keys(STATUS_LABELS) as TaskStatus[]).map((status) => ({
    status,
    label: t(STATUS_LABELS[status]),
    count: counts.known ? counts.value[status] : null,
  }));
  let summary: string;
  if (counts.known) {
    const total = Object.values(counts.value).reduce((sum, count) => sum + count, 0);
    summary = condensed
      ? t("taskPage.completionCount", { done: counts.value.done, total })
      : t("taskPage.totalCount", { count: total });
  } else {
    summary = t(counts.failed ? "taskPage.progressUnavailable" : "common.loading");
  }

  return (
    <section
      className="task-progress"
      aria-labelledby={titleId}
      data-task-progress
      data-condensed={condensed || undefined}
      data-task-progress-touch={coarse || undefined}
    >
      <div className="task-progress-heading">
        <h2 id={titleId} className="sr-only">
          {t("taskPage.progressOverview")}
        </h2>
        <div className="task-progress-summary">
          <span data-task-progress-spark aria-hidden="true">
            <MagicMark />
          </span>
          <span role="status">{summary}</span>
        </div>
      </div>
      <div className="task-progress-track" aria-hidden={interactiveTrack ? undefined : true}>
        {stages.map(({ status, label, count }) => {
          if (!count) return null;
          const props = {
            "data-stage": status,
            style: { flexGrow: count },
          };
          const actionLabel = t("taskPage.progressJump", { status: label, count });
          return interactiveTrack ? (
            <button
              key={status}
              type="button"
              {...props}
              className="task-progress-segment focus-outline"
              aria-label={actionLabel}
              title={actionLabel}
              onClick={() => onFocusStatus(status)}
            />
          ) : (
            <span key={status} className="task-progress-segment" {...props} />
          );
        })}
      </div>
      {!interactiveTrack && (
        <ul className="task-progress-stages">
          {stages.map(({ status, label, count }) => {
            const contents = (
              <>
                <span className="task-progress-stage-label">
                  <span className="task-progress-stage-dot" aria-hidden="true" />
                  <span>{label}</span>
                </span>
                <span className="task-progress-stage-count">{boardCountLabel(count)}</span>
              </>
            );
            return (
              <li key={status} data-stage={status}>
                {count ? (
                  <button
                    type="button"
                    className="task-progress-stage focus-outline"
                    aria-label={t("taskPage.progressJump", { status: label, count })}
                    onClick={() => onFocusStatus(status)}
                  >
                    {contents}
                  </button>
                ) : (
                  <span className="task-progress-stage">{contents}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
