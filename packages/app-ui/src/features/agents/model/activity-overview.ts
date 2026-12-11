import dayjs from "dayjs";
import {
  presentActivityToolCall,
  type ActivityDisplayItem,
  type ActivityEvent,
} from "./activity-presentation";

export const activityCategories = ["context", "execution", "tool", "output"] as const;
export type ActivityCategory = (typeof activityCategories)[number];
export type ActivityRange = "turn" | "week";

interface ActivityColumn {
  key: number;
  label: string;
  title: string;
  end: number;
  events: Record<ActivityCategory, ActivityDisplayItem[]>;
}

const minInterval = 2 * 60_000;
const turnColumns = 6;

export function eventForActivityItem(item: ActivityDisplayItem): ActivityEvent {
  return item.type === "group" ? item.representative : item.event;
}

export function categorizeActivity(event: ActivityEvent): ActivityCategory {
  switch (event.kind) {
    case "session_init":
    case "message_received":
    case "compaction_started":
    case "compaction_finished":
      return "context";
    case "tool_call":
    case "tool_output":
    case "shell":
      return "tool";
    case "text":
    case "file_change":
      return "output";
    default:
      return "execution";
  }
}

function activityColumn(key: number, end: number, label: string, title: string): ActivityColumn {
  return { key, end, label, title, events: { context: [], execution: [], tool: [], output: [] } };
}

/**
 * The runtime publishes a turn_end when it closes a turn. Use the latest
 * visible turn, or the currently streaming turn when it already has activity.
 * An unfinished empty turn leaves the preceding turn available to inspect.
 */
function latestTurn(events: readonly ActivityEvent[], latest: ActivityEvent): ActivityEvent {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event?.kind === "turn_end" && event.id < latest.id) return events[index + 1] ?? latest;
  }
  return events[0] ?? latest;
}

export function buildActivityOverview(
  events: readonly ActivityEvent[],
  items: readonly ActivityDisplayItem[],
  range: ActivityRange,
  now = Date.now(),
): { columns: ActivityColumn[]; count: number } {
  let columns: ActivityColumn[];
  let earliestId = -Infinity;
  const latest = items.at(-1);
  if (range === "week") {
    const first = dayjs(now).startOf("day").subtract(6, "day");
    columns = Array.from({ length: 7 }, (_, index) => {
      const day = first.add(index, "day");
      return activityColumn(
        day.valueOf(),
        day.add(1, "day").valueOf(),
        day.format("M/D"),
        day.format("YYYY-MM-DD"),
      );
    });
  } else if (latest) {
    const latestEvent = eventForActivityItem(latest);
    const first = latestTurn(events, latestEvent);
    earliestId = first.id;
    const start = Math.floor(first.created_at / minInterval) * minInterval;
    const interval =
      Math.max(1, Math.ceil((latestEvent.created_at - start + 1) / (turnColumns * minInterval))) *
      minInterval;
    columns = Array.from({ length: turnColumns }, (_, index) => {
      const from = start + index * interval;
      const to = from + interval;
      const label = dayjs(from).format("HH:mm");
      const end = dayjs(to).format("HH:mm");
      return activityColumn(from, to, label, `${label}–${end}`);
    });
  } else {
    columns = [];
  }

  let count = 0;
  for (const item of items) {
    const event = eventForActivityItem(item);
    if (event.id < earliestId) continue;
    const column = columns.find(
      ({ key, end }) => event.created_at >= key && event.created_at < end,
    );
    if (!column) continue;
    column.events[categorizeActivity(event)].push(item);
    count += 1;
  }
  return { columns, count };
}

export function activityItemTitle(item: ActivityDisplayItem): string | undefined {
  const event = eventForActivityItem(item);
  if (event.kind === "tool_call") {
    const { verb, arg } = presentActivityToolCall(event.payload);
    return arg ? `${verb} · ${arg}` : verb;
  }
  if (event.kind === "error" || event.kind === "stderr") {
    const detail = event.payload?.["message"];
    return typeof detail === "string" && detail.trim() ? detail : undefined;
  }
  if (item.type === "group" && item.kind === "text") {
    return item.text.trim().split("\n")[0]?.slice(0, 130);
  }
  return undefined;
}
