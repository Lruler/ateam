import { type CachedMessage, isCommittedMessage } from "@/features/channels/pending-message";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import { isCurrentUserId } from "@/features/session/current-user";
import { useTaskDetail } from "@/features/tasks/hooks/hooks";
import { TaskIcon } from "@/icons";
import { toPathSegment } from "@/lib/api";
import { t } from "@/lib/i18n";
import { studioTaskUrl } from "@/navigation/project-studio";
import { useNavActions } from "@/router";

export function readSentTaskContextId(message: CachedMessage): string | null {
  if (
    !isCommittedMessage(message) ||
    message.from_kind !== "user" ||
    !isCurrentUserId(message.from_user_id)
  ) {
    return null;
  }
  const id = message.metadata?.task_context_id;
  return typeof id === "string" && toPathSegment(id) !== null ? id : null;
}

/** A task request from a direct message opens on its own project board. */
export function MessageTaskContext({
  taskId,
  conversationId,
}: {
  taskId: string;
  conversationId: string;
}) {
  const agentDirect = useDirectPairs().some(
    (pair) => pair.conversation_id === conversationId && pair.counterpart.kind === "agent",
  );
  const detail = useTaskDetail(taskId, { enabled: agentDirect });
  const nav = useNavActions();
  const task = detail.data;
  if (
    !agentDirect ||
    !detail.isSuccess ||
    !task ||
    task.id !== taskId ||
    task.place.kind !== "workspace"
  ) {
    return null;
  }
  const href = studioTaskUrl(task.place.workspace_id, task.id);
  const label = t("messages.taskTitled", { number: task.task_number, title: task.title });
  return (
    <a
      href={href}
      data-message-task-context
      aria-label={label}
      title={label}
      className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-(--chip-radius) bg-bg-elevated px-2 text-left text-(length:--text-meta) font-medium text-accent hover:bg-bg-hover focus-outline"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        nav.go(href);
      }}
    >
      <TaskIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="shrink-0">#{task.task_number}</span>
      <span className="min-w-0 truncate" dir="auto">
        {task.title}
      </span>
    </a>
  );
}
