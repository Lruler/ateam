import { useMemo, useState } from "react";
import dayjs from "dayjs";
import { type TaskStatus, type TaskSystemMetadata, isTaskAssignmentEvent } from "@ateam/shared";
import { ChevronDownIcon, ChevronRightIcon } from "@/icons";
import { formatUserDisplayName } from "@/features/session/current-user";
import { makeUserNameResolver, useUsersById } from "@/features/users/hooks";
import { EventPerson, type EventPersonRef } from "@/features/tasks/components/task-event-person";
import { type TaskHistoryEntry, useTaskHistory } from "@/features/tasks/hooks/use-task-history";
import { t, tRich } from "@/lib/i18n";

/** Task lifecycle events, always visible inside the existing task detail. */
export function TaskHistorySection({
  taskId,
  preview = false,
}: {
  taskId: string;
  preview?: boolean;
}): JSX.Element | null {
  const { data: entries, isPending, isError, refetch } = useTaskHistory(taskId);
  const [expanded, setExpanded] = useState(false);
  if (!entries || entries.length === 0) {
    if (!preview) return null;
    if (isPending)
      return (
        <p className="task-detail-note" role="status">
          {t("common.loading")}
        </p>
      );
    if (isError) {
      return (
        <p className="task-detail-note" role="status">
          {t("teamWork.readFailure")}{" "}
          <button type="button" className="focus-outline underline" onClick={() => void refetch()}>
            {t("common.retry")}
          </button>
        </p>
      );
    }
    return <p className="task-detail-note">{t("taskPage.noExecutionProgress")}</p>;
  }
  const visibleEntries = preview && !expanded ? entries.slice(0, 3) : entries;

  return (
    <section data-task-history className="flex min-w-0 flex-col gap-2">
      {!preview && (
        <h2 className="chrome-label text-(length:--text-badge) font-medium text-text-muted">
          {t("tasks.history.title")}
        </h2>
      )}
      <ol data-task-history-list className={preview ? undefined : "max-h-64 overflow-y-auto"}>
        {visibleEntries.map((entry) => (
          <TaskHistoryItem key={entry.id} entry={entry} />
        ))}
      </ol>
      {preview && entries.length > 3 && (
        <button
          type="button"
          className="task-detail-more focus-outline"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "taskPage.fewerProgressEvents" : "taskPage.moreProgressEvents", {
            count: entries.length,
          })}
        </button>
      )}
    </section>
  );
}

function TaskHistoryItem({ entry }: { entry: TaskHistoryEntry }): JSX.Element {
  const usersById = useUsersById();
  const resolver = useMemo(() => makeUserNameResolver(usersById), [usersById]);
  const { meta } = entry;
  const actor: EventPersonRef | null = !("actor" in meta)
    ? null
    : meta.actor.kind === "user"
      ? {
          kind: "user",
          id: meta.actor.id,
          name: formatUserDisplayName(meta.actor.id, resolver) || meta.actor.name,
        }
      : { kind: "agent", id: meta.actor.id, name: meta.actor.name };
  const at = dayjs(entry.createdAt);

  return (
    <li
      data-task-history-item
      data-task-history-kind={meta.subtype === "task_status" ? meta.task_status : "change"}
    >
      <span data-task-history-dot aria-hidden />
      <span data-task-history-text>
        {"actor" in meta && actor ? (
          describe(meta, <EventPerson person={actor} />)
        ) : (
          <span data-task-history-status>{statusLabel(meta.task_status)}</span>
        )}
      </span>
      <time dateTime={at.toISOString()} title={at.format("YYYY-MM-DD HH:mm:ss")}>
        {at.format(at.isSame(dayjs(), "year") ? "MM-DD HH:mm" : "YYYY-MM-DD")}
      </time>
    </li>
  );
}

function describe(meta: TaskSystemMetadata, actor: JSX.Element): React.ReactNode {
  switch (meta.subtype) {
    case "task_status":
      return tRich("tasks.history.moved", {
        actor,
        status: <span data-task-history-status>{statusLabel(meta.task_status)}</span>,
      });
    case "task_create":
      return tRich(
        meta.cross_conversation === true ? "tasks.history.filed" : "tasks.history.created",
        { actor },
      );
    case "task_edit":
      return tRich("tasks.history.edited", { actor });
    case "task_claim":
    case "task_assign":
    case "task_unclaim": {
      // Ownership writes by someone else read as assign / unassign.
      if (!isTaskAssignmentEvent(meta)) {
        return tRich(
          meta.subtype === "task_claim" ? "tasks.history.claimed" : "tasks.history.unclaimed",
          { actor },
        );
      }
      const assignee = meta.task_assignee;
      if (meta.subtype !== "task_unclaim" && assignee) {
        return tRich("tasks.history.assigned", {
          actor,
          assignee: (
            <EventPerson
              person={
                assignee.type === "agent"
                  ? { kind: "agent", id: assignee.id, name: assignee.name }
                  : { kind: "user", id: assignee.id, name: assignee.name }
              }
            />
          ),
        });
      }
      return tRich(
        meta.subtype === "task_unclaim"
          ? "tasks.history.unassigned"
          : "tasks.history.assignedNobody",
        { actor },
      );
    }
  }
}

function statusLabel(status: TaskStatus): string {
  switch (status) {
    case "todo":
      return t("tasks.todo");
    case "in_progress":
      return t("tasks.inProgress");
    case "in_review":
      return t("tasks.inReview");
    case "done":
      return t("tasks.done");
    case "closed":
      return t("tasks.closed");
  }
}
