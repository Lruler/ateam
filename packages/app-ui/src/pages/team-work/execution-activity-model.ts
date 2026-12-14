import type { ProjectWork } from "@ateam/shared";
import { projectEvidence, type WorkEvidence } from "./team-work-model";

export type ExecutionRange = "today" | "week";
export type ExecutionBucket = { start: number; end: number; hour?: number };

type TaskActivity = NonNullable<ProjectWork["task_events"]>[number];
type ActivityDetails =
  | { kind: "task"; event: TaskActivity }
  | { kind: "evidence"; event: WorkEvidence };

export type ExecutionActivity = ActivityDetails & { at: number; key: string };

export function executionBuckets(range: ExecutionRange, now: number): ExecutionBucket[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (range === "today") {
    return Array.from({ length: 6 }, (_, index) => {
      const hour = index * 4;
      const start = new Date(today);
      const end = new Date(today);
      start.setHours(hour);
      end.setHours(hour + 4);
      return { start: start.getTime(), end: end.getTime(), hour };
    });
  }

  return Array.from({ length: 7 }, (_, index) => {
    const start = new Date(today);
    const end = new Date(today);
    start.setDate(today.getDate() - 6 + index);
    end.setDate(today.getDate() - 5 + index);
    return { start: start.getTime(), end: end.getTime() };
  });
}

/** The rows use the project roster and the events use the existing viewer-scoped work response. */
export function groupExecutionActivity(
  agentIds: readonly string[],
  work: ProjectWork,
  buckets: readonly { start: number; end: number }[],
) {
  const series = new Map(
    agentIds.map((id) => [id, buckets.map((): ExecutionActivity[] => [])] as const),
  );

  const add = (agentId: string, activity: ExecutionActivity) => {
    const cells = series.get(agentId);
    if (!cells) return;
    const bucket = buckets.findIndex(({ start, end }) => activity.at >= start && activity.at < end);
    cells[bucket]?.push(activity);
  };
  for (const event of work.task_events ?? []) {
    add(event.agent_id, { kind: "task", event, at: event.at, key: event.id });
  }
  for (const event of projectEvidence(work)) {
    add(event.record.agent_id, {
      kind: "evidence",
      event,
      at: event.record.at,
      key: event.kind + ":" + event.record.id,
    });
  }
  for (const cells of series.values()) {
    for (const events of cells) events.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  }
  return series;
}
