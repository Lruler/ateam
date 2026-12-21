import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiPaths, ProjectWorkSchema, type ProjectWork, type TaskDetailDto } from "@ateam/shared";
import { api, ApiError } from "@/lib/api";

type ProjectRun = ProjectWork["runs"][number];
type ProjectChange = ProjectWork["changes"][number];

// A task can retain private evidence after reassignment. Only a known
// workspace change may be quoted to an agent other than its author.
export function canReferenceChange(
  change: Pick<ProjectChange, "source_kind" | "agent_id">,
  recipient: string | undefined,
) {
  return !!recipient && (change.source_kind === "workspace" || change.agent_id === recipient);
}

export type TaskEvidenceAssociation = "task_link" | "shared_turn";
export type TaskEvidenceChange = ProjectChange & { association: TaskEvidenceAssociation };
export type TaskEvidenceRun = ProjectRun & { agentName: string };

export type TaskEvidenceCommit = NonNullable<ProjectWork["commits"]>[number];
interface TaskEvidence {
  commits: TaskEvidenceCommit[];
  runs: TaskEvidenceRun[];
  changes: TaskEvidenceChange[];
}

const EMPTY_EVIDENCE: TaskEvidence = { runs: [], changes: [], commits: [] };

function turnCoordinate(record: {
  turn_id?: string;
  agent_id: string;
  channel_id: string;
}): string | null {
  return record.turn_id
    ? JSON.stringify([record.turn_id, record.agent_id, record.channel_id])
    : null;
}

/** Use explicit backend task links or a server-verified turn shared by exactly one visible task. */
export function projectTaskExecutionEvidence(
  task: Pick<TaskDetailDto, "id" | "place" | "assignee">,
  work: ProjectWork,
): TaskEvidence {
  if (task.place.kind !== "workspace") return EMPTY_EVIDENCE;

  const events = (work.task_events ?? []).filter(
    (event) => event.task_id === task.id && event.channel_id === task.place.conversation_id,
  );
  const turnTasks = new Map<string, Set<string>>();
  // The flag also covers the server's task-event window. A partial window
  // cannot establish that another task did not share the recorded turn.
  if (work.has_more_changes === false) {
    for (const event of work.task_events ?? []) {
      const key = turnCoordinate(event);
      if (key === null) continue;
      const tasks = turnTasks.get(key) ?? new Set<string>();
      tasks.add(event.task_id);
      turnTasks.set(key, tasks);
    }
  }

  function association(record: ProjectChange): TaskEvidenceAssociation | null {
    if (record.task) return record.task.id === task.id ? "task_link" : null;
    if (record.channel_id !== task.place.conversation_id || record.source_kind === "direct_pair")
      return null;
    const key = turnCoordinate(record);
    const tasks = key ? turnTasks.get(key) : undefined;
    return tasks?.size === 1 && tasks.has(task.id) ? "shared_turn" : null;
  }

  const agentNames = new Map(
    (work.agents ?? []).map((agent) => [agent.agent_id, agent.agent_name]),
  );
  const assignee = task.assignee?.type === "agent" ? task.assignee : undefined;
  const runs = work.runs.flatMap((run): TaskEvidenceRun[] => {
    if (run.task?.id !== task.id) return [];
    const agentName =
      agentNames.get(run.agent_id) ??
      (assignee?.id === run.agent_id ? assignee.name : undefined) ??
      events.find((event) => event.agent_id === run.agent_id)?.agent_name ??
      run.agent_id;
    return [{ ...run, agentName }];
  });
  return {
    runs,
    commits: (work.commits ?? []).filter((commit) => commit.task?.id === task.id),
    changes: work.changes.flatMap((record) => {
      const link = association(record);
      return link ? [{ ...record, association: link }] : [];
    }),
  };
}

function projectWorkUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function useTaskExecutionEvidence(task: TaskDetailDto | undefined) {
  const workspaceId = task?.place.kind === "workspace" ? task.place.workspace_id : undefined;
  const work = useQuery({
    queryKey: ["workspaces", workspaceId, "team-activity"],
    queryFn: async ({ signal }) =>
      ProjectWorkSchema.parse(await api(apiPaths.projectWork(workspaceId!), { signal })),
    enabled: !!workspaceId,
    retry: false,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => (projectWorkUnavailable(query.state.error) ? false : 5000),
  });
  const record = work.isSuccess ? work.data : undefined;
  const unavailable = !workspaceId || projectWorkUnavailable(work.error);
  const evidence = useMemo(
    () => (task && record ? projectTaskExecutionEvidence(task, record) : EMPTY_EVIDENCE),
    [record, task],
  );
  return {
    ...evidence,
    available: !unavailable,
    isPending: !unavailable && work.isPending,
    isError: !unavailable && work.isError,
    hasMoreChanges: record?.has_more_changes === true,
    refetch: work.refetch,
  };
}
