import { useEffect, useState } from "react";
import type { TaskStatus } from "@silverhand/shared";
import { useQueryClient } from "@tanstack/react-query";
import {
  boardVisibleItems,
  boardColumnCanGrow,
  useBoardColumns,
  useBoardCounts,
} from "@/features/tasks/hooks/use-board";
import { boardCountsKey, boardFilterKey } from "@/features/tasks/model/board-query";
import { DEFAULT_TASK_FILTERS, type TaskFilters } from "@/features/tasks/model/task-filters";
import { FIRST_COLUMN_WINDOW, growColumnWindow } from "@/features/tasks/model/column-window";
import { taskStatusLabel, TASK_STATUS_ICON } from "@/features/tasks/components/task-status-badge";
import { ChevronRightIcon, TaskIcon } from "@/icons";
import { t } from "@/lib/i18n";

const statuses: TaskStatus[] = ["todo", "in_progress", "in_review", "done", "closed"];
const defaultOrder: TaskStatus[] = ["in_progress", "in_review", "todo", "done", "closed"];

export function AgentTasks({
  agentId,
  initialStage,
  projectId,
  openTask,
}: {
  agentId: string;
  initialStage?: "in_review";
  projectId: string | null;
  openTask: (id: string) => void;
}) {
  const filters: TaskFilters = {
    ...DEFAULT_TASK_FILTERS,
    workspaceId: projectId,
    assignee: { kind: "person", person: { type: "agent", id: agentId } },
  };
  const counts = useBoardCounts(filters);
  const qc = useQueryClient();
  const [choice, setChoice] = useState<TaskStatus | null>(initialStage ?? null);
  const [window, setWindow] = useState(FIRST_COLUMN_WINDOW);
  const active =
    choice ??
    (counts.known ? defaultOrder.find((key) => counts.value[key] > 0) : undefined) ??
    "in_progress";
  useEffect(() => {
    if (counts.known && !choice) setChoice(active);
  }, [active, counts.known, choice]);
  const columns = useBoardColumns({
    filters,
    window,
    enabled: counts.known || counts.failed,
    isCollapsed: (key) => key !== active,
  });
  const column = columns[active];
  const rows = boardVisibleItems(column, window, active);
  return (
    <section className="tw-section" aria-label={t("teamWork.tasks")}>
      <h3>
        <TaskIcon aria-hidden />
        {t("teamWork.tasks")}
      </h3>
      <div className="tw-task-filters" role="group" aria-label={t("tasks.status")}>
        {statuses.map((key) => {
          const Icon = TASK_STATUS_ICON[key];
          return (
            <button
              key={key}
              type="button"
              className="focus-outline"
              data-state={key}
              aria-pressed={active === key}
              onClick={() => setChoice(key)}
            >
              <Icon aria-hidden />
              {taskStatusLabel(key)} <b>{counts.known ? counts.value[key] : "—"}</b>
            </button>
          );
        })}
      </div>
      {!counts.known && counts.failed && (
        <p role="alert" className="tw-note">
          {t("teamWork.readFailure")}{" "}
          <button
            type="button"
            onClick={() =>
              void qc.invalidateQueries({
                queryKey: boardCountsKey(boardFilterKey(filters)),
                exact: true,
              })
            }
          >
            {t("common.retry")}
          </button>
        </p>
      )}
      {column.isError ? (
        <p className="tw-note" role="alert">
          {t("tasks.couldntLoadTasks")}{" "}
          <button type="button" onClick={column.refetch}>
            {t("common.retry")}
          </button>
        </p>
      ) : (!counts.known && !counts.failed) || column.isLoading ? (
        <p className="tw-note" role="status">
          {t("common.loading")}
        </p>
      ) : rows.length ? (
        <ul className="tw-results">
          {rows.map((task) => (
            <li key={task.id}>
              <button
                type="button"
                className="tw-result focus-outline"
                onClick={() => openTask(task.id)}
              >
                <span className="tw-number">#{task.task_number}</span>
                <span className="tw-result-main">
                  <strong dir="auto">{task.title}</strong>
                  <small dir="auto">
                    {task.place.kind === "workspace"
                      ? task.place.channel_name
                      : t("messages.directMessage")}
                  </small>
                </span>
                <ChevronRightIcon aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tw-note">{t("teamWork.noTasks")}</p>
      )}
      {!column.isError && rows.length > 0 && boardColumnCanGrow(column, window, active) && (
        <button
          type="button"
          className="tw-more focus-outline"
          disabled={column.isFetching}
          onClick={() => setWindow(growColumnWindow(window, active))}
        >
          {t("teamWork.more")}
        </button>
      )}
    </section>
  );
}
