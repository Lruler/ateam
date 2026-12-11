import type { AgentDto, ProjectWork } from "@silverhand/shared";

export type WorkStatus = NonNullable<ProjectWork["agents"]>[number]["status"];
export type WorkRun = ProjectWork["runs"][number];
export type WorkFile = ProjectWork["changes"][number];
export type WorkCommit = NonNullable<ProjectWork["commits"]>[number];
export type WorkEvidence =
  | { kind: "file"; record: WorkFile }
  | { kind: "commit"; record: WorkCommit };

export { activeProjects, joinedProjectChats } from "@/features/workspaces/project-studio-model";

function groupByAgent<T>(records: readonly T[], key: (record: T) => string) {
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const id = key(record);
    const existing = groups.get(id);
    if (existing) existing.push(record);
    else groups.set(id, [record]);
  }
  return groups;
}

export function projectEvidence(work?: ProjectWork): WorkEvidence[] {
  return [
    ...(work?.changes ?? []).map((record) => ({ kind: "file" as const, record })),
    ...(work?.commits ?? []).map((record) => ({ kind: "commit" as const, record })),
  ].sort((a, b) => b.record.at - a.record.at || a.record.id.localeCompare(b.record.id));
}
export function recentEvidence(work: ProjectWork, agentId: string) {
  return projectEvidence(work).filter((row) => row.record.agent_id === agentId);
}

export function teamRoster(agents: readonly AgentDto[], work?: ProjectWork) {
  const statuses = new Map(work?.agents?.map((a) => [a.agent_id, a.status]));
  const assignments = groupByAgent(work?.assignments ?? [], (a) => a.agent_id);
  const runs = groupByAgent(work?.runs ?? [], (a) => a.agent_id);
  const evidence = groupByAgent(projectEvidence(work), (e) => e.record.agent_id);
  // A completion here is an event recorded against the owner at that time.
  // It does not establish the current task status or the author of a file.
  const completions = groupByAgent(
    (work?.task_events ?? [])
      .filter((e) => e.kind === "task_completed")
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)),
    (e) => e.agent_id,
  );
  return agents
    .map((agent) => {
      const active = runs.get(agent.id) ?? [];
      const status: WorkStatus = statuses.get(agent.id) ?? (active.length ? "running" : "unknown");
      return {
        agent,
        name: agent.display_name || agent.name,
        status,
        runs: active,
        assignments: assignments.get(agent.id) ?? [],
        completions: completions.get(agent.id) ?? [],
        evidence: evidence.get(agent.id) ?? [],
      };
    })
    .sort(
      (a, b) =>
        Number(b.status === "running") - Number(a.status === "running") ||
        a.name.localeCompare(b.name) ||
        a.agent.id.localeCompare(b.agent.id),
    );
}
export type MemberWork = ReturnType<typeof teamRoster>[number];

type Delivery = {
  owner: MemberWork;
  at: number;
  key: string;
} & (
  | { kind: "completion"; event: MemberWork["completions"][number] }
  | { kind: "evidence"; entry: WorkEvidence }
);

/** Only a visible member's attributed events can enter the team feed. */
export function teamDeliveries(rows: readonly MemberWork[]): Delivery[] {
  const feed: Delivery[] = [];
  for (const owner of rows) {
    for (const event of owner.completions) {
      feed.push({ kind: "completion", owner, event, at: event.at, key: "task:" + event.id });
    }
    for (const entry of owner.evidence) {
      feed.push({
        kind: "evidence",
        owner,
        entry,
        at: entry.record.at,
        key: entry.kind + ":" + entry.record.id,
      });
    }
  }
  return feed.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

export function workPath(path: string) {
  const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { directory: path.slice(0, Math.max(split, 0)), name: path.slice(split + 1) || path };
}

export function filterDeliveries(records: readonly WorkEvidence[], query: string) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return records;
  return records.filter((entry) => {
    const text = [
      entry.kind === "file" ? entry.record.path : entry.record.title,
      entry.record.agent_name,
      entry.record.channel_title,
    ]
      .join(" ")
      .toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function reviewQueue(row: MemberWork) {
  const tasks = row.assignments.filter((a) => a.status === "in_review");
  // The server returns all running tasks and up to three most recent per other stage.
  // Only a filled review preview or an older response with unknown stages can hide another review.
  const total = row.assignments[0]?.open_count;
  const incomplete =
    row.assignments.some((a) => a.status == null) ||
    (tasks.length >= 3 && (total == null || total > row.assignments.length));
  return { tasks, incomplete };
}

/** Never leave a hidden file actionable or silently replace an invalid external link. */
export function visibleReviewRecord<T>(
  scope: readonly T[],
  results: readonly T[],
  requested: string | null,
  key: (item: T) => string,
  preferred: (item: T) => boolean,
) {
  if (requested !== null) {
    const linked = scope.find((item) => key(item) === requested);
    if (!linked) return { missing: true, picked: undefined };
    return { missing: false, picked: results.includes(linked) ? linked : results[0] };
  }
  return { missing: false, picked: results.find(preferred) ?? results[0] };
}
