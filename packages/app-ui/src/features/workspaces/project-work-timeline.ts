import type { ProjectWork } from "@silverhand/shared";

export type ProjectWorkChange = ProjectWork["changes"][number];
export type ProjectWorkCommit = NonNullable<ProjectWork["commits"]>[number];
export type ProjectTaskEvent = NonNullable<ProjectWork["task_events"]>[number];
type WorkRecord = ProjectWorkChange | ProjectWorkCommit | ProjectTaskEvent;
type WorkTask = NonNullable<ProjectWorkChange["task"]>;

type Origin = {
  id: string;
  at: number;
  agentId: string;
  agentName: string;
  channelId: string;
  channelTitle: string;
  sourceKind: "workspace" | "direct_pair";
  taskRef?: WorkTask;
};

export type ProjectWorkTurn = Origin & {
  kind: "turn";
  startedAt: number;
  files: ProjectWorkChange[];
  commits: ProjectWorkCommit[];
  tasks: ProjectTaskEvent[];
  artifacts: ProjectWorkChange[];
};

export type TimelineItem =
  | ProjectWorkTurn
  | (Origin &
      (
        | { kind: "change"; files: ProjectWorkChange[] }
        | { kind: "artifact"; file: ProjectWorkChange }
        | { kind: "commit"; commit: ProjectWorkCommit }
        | { kind: "task"; task: ProjectTaskEvent }
      ));

export type TimelineDay = {
  date: number;
  items: TimelineItem[];
};

function localMidnight(at: number) {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day;
}

function sourceKind(record: WorkRecord): Origin["sourceKind"] {
  return ("source_kind" in record && record.source_kind) || "workspace";
}

function taskRef(record: WorkRecord): WorkTask | undefined {
  if ("task_id" in record) {
    return { id: record.task_id, title: record.title, number: record.number };
  }
  return record.task;
}

function turnScope(record: WorkRecord): string {
  return JSON.stringify([record.agent_id, sourceKind(record), record.channel_id, record.turn_id]);
}

function origin(id: string, record: WorkRecord): Origin {
  return {
    id,
    at: record.at,
    agentId: record.agent_id,
    agentName: record.agent_name,
    channelId: record.channel_id,
    channelTitle: record.channel_title,
    sourceKind: sourceKind(record),
    taskRef: taskRef(record),
  };
}

/** Each recorded turn owns its results; standalone events keep their original actions. */
export function buildWorkTimeline(
  changes: readonly ProjectWorkChange[],
  now: number,
  commits: readonly ProjectWorkCommit[] = [],
  tasks: readonly ProjectTaskEvent[] = [],
) {
  const days: TimelineDay[] = Array.from({ length: 7 }, (_, index) => {
    const day = localMidnight(now);
    day.setDate(day.getDate() - (6 - index));
    return { date: day.getTime(), items: [] };
  });
  const byDate = new Map(days.map((day) => [day.date, day]));
  const items = new Map<string, TimelineItem>();
  const attributedTurns = new Set(
    [...changes, ...commits].filter((record) => record.turn_id && record.task).map(turnScope),
  );
  const taskIdsByTurn = new Map<string, Set<string>>();
  for (const event of tasks) {
    if (!event.turn_id || event.handoff) continue;
    const scope = turnScope(event);
    const ids = taskIdsByTurn.get(scope) ?? new Set<string>();
    ids.add(event.task_id);
    taskIdsByTurn.set(scope, ids);
  }
  function turn(record: WorkRecord) {
    const target = taskRef(record);
    if (!record.turn_id && (!target || "task_id" in record)) return;
    const scope = turnScope(record);
    const splitTask = attributedTurns.has(scope) || (taskIdsByTurn.get(scope)?.size ?? 0) > 1;
    const id = record.turn_id
      ? `turn:${scope}${target && splitTask ? `:${JSON.stringify(target.id)}` : ""}`
      : `evidence:${JSON.stringify([
          target?.id,
          scope,
          "operation_id" in record ? (record.operation_id ?? record.id) : record.id,
        ])}`;
    const startedAt = "started_at" in record ? record.started_at : record.at;
    const existing = items.get(id);
    if (existing?.kind === "turn") {
      existing.startedAt = Math.min(existing.startedAt, startedAt);
      existing.at = Math.max(existing.at, record.at);
      existing.taskRef ??= target;
      return existing;
    }
    const item: ProjectWorkTurn = {
      ...origin(id, record),
      kind: "turn",
      startedAt,
      files: [],
      commits: [],
      tasks: [],
      artifacts: [],
    };
    items.set(id, item);
    return item;
  }
  for (const change of changes) {
    const artifact = change.kind === "upload";
    const group = turn(change);
    if (group) {
      (artifact ? group.artifacts : group.files).push(change);
      continue;
    }
    const id = artifact ? `artifact:${change.id}` : `change:${change.operation_id ?? change.id}`;
    const item = items.get(id);
    if (item?.kind === "change") {
      item.files.push(change);
      item.at = Math.max(item.at, change.at);
      continue;
    }
    const source = origin(id, change);
    items.set(
      id,
      artifact
        ? { ...source, kind: "artifact", file: change }
        : { ...source, kind: "change", files: [change] },
    );
  }
  for (const commit of commits) {
    const group = turn(commit);
    if (group) group.commits.push(commit);
    else {
      const id = `commit:${commit.id}`;
      items.set(id, { ...origin(id, commit), kind: "commit", commit });
    }
  }
  for (const task of tasks) {
    // Keep explicit cross-Agent transfers on the timeline at their actual time.
    const group = task.handoff ? undefined : turn(task);
    if (group) group.tasks.push(task);
    else {
      const id = `task:${task.id}`;
      items.set(id, { ...origin(id, task), kind: "task", task });
    }
  }
  for (const item of items.values()) {
    if (item.kind !== "turn") continue;
    item.tasks.sort((a, b) => b.at - a.at);
    item.commits.sort((a, b) => b.at - a.at);
  }
  for (const item of [...items.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))) {
    const day = byDate.get(localMidnight(item.at).getTime());
    if (!day) continue;
    day.items.push(item);
  }
  return days;
}

/** Fit the visible day around the recorded events while keeping their relative spacing. */
export function timelineDayBounds(day: TimelineDay) {
  const nextDay = new Date(day.date);
  nextDay.setDate(nextDay.getDate() + 1);
  const dayEnd = nextDay.getTime();
  if (!day.items.length) return { startAt: day.date, endAt: dayEnd };

  const hour = 60 * 60_000;
  const padding = 20 * 60_000;
  const firstAt = day.items.at(-1)!.at;
  const lastAt = day.items[0]!.at;
  const start = day.date + Math.floor((firstAt - padding - day.date) / hour) * hour;
  const end = day.date + Math.ceil((lastAt + padding - day.date) / hour) * hour;
  const startAt = Math.max(day.date, Math.min(start, dayEnd - 2 * hour));
  const endAt = Math.min(dayEnd, Math.max(end, startAt + 2 * hour));
  return { startAt, endAt };
}
