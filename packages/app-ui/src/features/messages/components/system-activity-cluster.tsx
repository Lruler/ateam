import dayjs from "dayjs";
import { memo, useEffect, useState } from "react";
import type { MessageDto, UserDto } from "@silverhand/shared";
import { SystemMessage } from "./system-message";
import type { ChannelReference } from "./channel-ref";
import type { WorkspaceChannelReference } from "./conversation-ref";
import { TaskRef } from "./task-ref";
import { formatUserDisplayName } from "@/features/session/current-user";
import { useUserResolver } from "./system-message/shared";
import { createdTogether, foldTaskRuns } from "../model/fold-task-runs";
import { t } from "@/lib/i18n";

/**
 * Activity cluster — renders a contiguous run of low-priority system
 * events (the `task_*` family) as a single muted narration strip rather
 * than as N independent message rows (PR-10). (`rename` / `session_cleared`
 * were removed from the clusterable set in #task:1145 — they render
 * standalone.)
 *
 * The grouping decision lives in `group-messages.ts`; this component
 * only paints the visual frame:
 *  - skip the avatar lane (the cluster's content aligns to the chat
 *    column, just like a real reply body) so the strip doesn't carry
 *    "this is N independent senders' rows" mass.
 *  - left rail (1px subtle) + 10px inset to give the strip a single
 *    anchor edge — this is what makes "this is one activity segment"
 *    legible after the per-row chrome is demoted.
 *  - tight inner stacking (2px row gap) so multi-event clusters look
 *    like one strip, not N stacked rows.
 *  - 7px outer margin so the strip detaches from real messages above
 *    and below it.
 *  - background is intentionally transparent — cards are reserved for
 *    info blocks (`schedule_fire`, context-card series, `mention_cc`,
 *    `onboarding`); a tinted cluster would compete with
 *    those and re-introduce the "everything is a card" density problem
 *    PR-10 is meant to undo.
 *
 * The per-row demotion (actor → muted, chip → transparent + outline,
 * pill → transparent + outline, dot → smaller) is handled entirely via
 * CSS scoped to `.system-activity-cluster` in `chrome.css`. This keeps
 * the per-subtype renderers in `system-message.tsx` unchanged — they
 * still know how to render standalone, and the cluster just borrows
 * their structured output and restyles it from the outside.
 */
export interface SystemActivityClusterProps {
  messages: MessageDto[];
  jumpMessageId?: string | null;
  conversationRefsById?: Map<string, WorkspaceChannelReference>;
  onOpenConversationRef?: (id: string) => void;
  channelsByName?: Map<string, ChannelReference | null>;
  onOpenChannelRef?: (channelId: string) => void;
  humansByName?: Map<string, UserDto>;
}

export const SystemActivityCluster = memo(function SystemActivityCluster({
  messages,
  jumpMessageId,
  ...rowProps
}: SystemActivityClusterProps): JSX.Element {
  const batch = createdTogether(messages);
  if (batch && !batch.some((item) => item.id === jumpMessageId)) {
    return <CreatedTaskBatch tasks={batch} />;
  }
  return (
    <div className="system-activity-cluster" data-system-activity-cluster={String(messages.length)}>
      {foldTaskRuns(messages).map((fold) => (
        <TaskEventFoldRow
          key={fold.key}
          events={fold.events}
          jumpMessageId={jumpMessageId}
          {...rowProps}
        />
      ))}
    </div>
  );
});

function CreatedTaskBatch({ tasks }: { tasks: NonNullable<ReturnType<typeof createdTogether>> }) {
  const users = useUserResolver();
  const actor = tasks[0]!.meta.actor;
  const name =
    actor.kind === "user" ? formatUserDisplayName(actor.id, users) || actor.name : actor.name;
  return (
    <div
      className="system-activity-cluster created-task-batch"
      data-system-activity-cluster={tasks.length}
    >
      <span className="created-task-caption">
        {name} {t("ui.studio.createdTasks", { count: tasks.length })}
      </span>
      <span className="created-task-links">
        {tasks.map(({ id, meta }) => (
          <span key={id} id={`msg-${id}`}>
            <TaskRef taskNumber={meta.task_number} bare />
          </span>
        ))}
      </span>
    </div>
  );
}

type RowProps = Omit<SystemActivityClusterProps, "messages">;

/** One task's consecutive events as their latest line. Earlier events open under
 *  it, with their times, from the count at the end of the line. */
function TaskEventFoldRow({
  events,
  jumpMessageId,
  ...rowProps
}: RowProps & { events: MessageDto[] }) {
  const [expanded, setExpanded] = useState(false);
  const latest = events[events.length - 1]!;
  const folded = events.length > 1;
  const revealEarlier =
    jumpMessageId !== latest.id && events.some((event) => event.id === jumpMessageId);
  const open = expanded || revealEarlier;
  useEffect(() => {
    if (revealEarlier) setExpanded(true);
  }, [revealEarlier]);

  return (
    <div data-activity-fold={folded ? (open ? "open" : "closed") : "single"}>
      <div data-activity-row className="relative">
        <ActivityTime at={latest.created_at} />
        <SystemMessage message={latest} jumpFlash={latest.id === jumpMessageId} {...rowProps} />
        {folded ? (
          <button
            type="button"
            data-activity-fold-toggle
            aria-expanded={open}
            onClick={() => setExpanded((value) => !value)}
          >
            {t("messages.activityRecords", { count: events.length })}
          </button>
        ) : null}
      </div>
      {folded && open ? (
        <div data-activity-history>
          {events.map((event) => (
            <div key={event.id} data-activity-row className="relative">
              <ActivityTime at={event.created_at} />
              <SystemMessage
                message={event}
                jumpFlash={event.id !== latest.id && event.id === jumpMessageId}
                suppressMessageAnchor={event.id === latest.id}
                {...rowProps}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ActivityTime({ at }: { at: number }): JSX.Element {
  const createdAt = dayjs(at);

  return (
    <time
      data-activity-time
      dateTime={createdAt.toISOString()}
      title={createdAt.format("YYYY-MM-DD HH:mm:ss")}
    >
      {createdAt.format("HH:mm")}
    </time>
  );
}
