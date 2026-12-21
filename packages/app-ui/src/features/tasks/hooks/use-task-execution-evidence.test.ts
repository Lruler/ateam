import type { ProjectWork, TaskDetailDto } from "@ateam/shared";
import { expect, it } from "vitest";
import { canReferenceChange, projectTaskExecutionEvidence } from "./use-task-execution-evidence";

const task: Pick<TaskDetailDto, "id" | "place" | "assignee"> = {
  id: "current",
  place: {
    kind: "workspace",
    workspace_id: "project",
    conversation_id: "room",
    channel_name: "Review",
  },
  assignee: { type: "agent", id: "assignee", name: "Assigned Agent" },
};
const current = { id: task.id, number: 17, title: "Current task" };
const other = { id: "other", number: 17, title: "Different task with the same number" };
const change: ProjectWork["changes"][number] = {
  id: "file",
  turn_id: "turn-42",
  agent_id: "author",
  agent_name: "Author",
  channel_id: "room",
  channel_title: "Review",
  kind: "edit",
  path: "docs/guide.md",
  at: 50,
  started_at: 49,
  before: "old",
  after: "new",
  patch: null,
  truncated: false,
};
const event: NonNullable<ProjectWork["task_events"]>[number] = {
  id: "event",
  task_id: current.id,
  number: current.number,
  title: current.title,
  turn_id: "turn-42",
  agent_id: "author",
  agent_name: "Author",
  channel_id: "room",
  channel_title: "Review",
  kind: "task_in_review",
  actor_kind: "agent",
  at: 52,
};
const run: ProjectWork["runs"][number] = {
  agent_id: "assignee",
  channel_id: "direct",
  channel_title: "",
  started_at: 48,
  status: "tool_running",
  source_kind: "direct_pair",
  subject: "docs/guide.md",
  tool: "edit",
  task: current,
};

it("uses opaque task identity for live runs and explicitly attributed file changes", () => {
  const result = projectTaskExecutionEvidence(task, {
    runs: [run, { ...run, task: other }, { ...run, task: undefined }],
    assignments: [],
    changes: [
      { ...change, task: other },
      { ...change, id: "exact", task: current, channel_id: "direct", source_kind: "direct_pair" },
    ],
    task_events: [event, { ...event, task_id: other.id }],
    has_more_changes: true,
  });
  expect(result.runs).toEqual([{ ...run, agentName: "Assigned Agent" }]);
  expect(result.changes.map(({ id, association }) => [id, association])).toEqual([
    ["exact", "task_link"],
  ]);
});

it("includes only the uniquely attributable confirmed turn in the task conversation", () => {
  const sharedTurn = projectTaskExecutionEvidence(task, {
    runs: [],
    assignments: [],
    changes: [
      change,
      { ...change, id: "other-agent", agent_id: "assignee" },
      { ...change, id: "other-room", channel_id: "another-room" },
      { ...change, id: "other-turn", turn_id: "turn-43" },
      { ...change, id: "other-task", task: other },
      { ...change, id: "private", source_kind: "direct_pair" },
    ],
    task_events: [event, { ...event, id: "same-task-again" }],
    has_more_changes: false,
  });
  expect(sharedTurn.changes).toEqual([{ ...change, association: "shared_turn" }]);
});

it("omits a shared turn when it concerns two tasks or the visible evidence window is incomplete", () => {
  const work = {
    runs: [],
    assignments: [],
    changes: [change],
    task_events: [event],
    has_more_changes: false,
  };
  expect(
    projectTaskExecutionEvidence(task, {
      ...work,
      task_events: [event, { ...event, id: "competing-task-event", task_id: other.id }],
    }).changes,
  ).toEqual([]);
  expect(projectTaskExecutionEvidence(task, { ...work, has_more_changes: true }).changes).toEqual(
    [],
  );
  expect(
    projectTaskExecutionEvidence(task, { ...work, has_more_changes: undefined }).changes,
  ).toEqual([]);
});
it("includes only commits explicitly linked to the current task, never a neighbouring DM", () => {
  const commit = {
    id: "a",
    agent_id: "author",
    agent_name: "Author",
    channel_id: "private",
    channel_title: "DM",
    at: 1,
    repository: null,
    title: "fix",
    source_kind: "direct_pair" as const,
  };
  const result = projectTaskExecutionEvidence(task, {
    runs: [],
    assignments: [],
    changes: [],
    commits: [
      { ...commit, task: current },
      { ...commit, id: "b", task: other },
      { ...commit, id: "c" },
    ],
  });
  expect(result.commits.map((x) => x.id)).toEqual(["a"]);
});

it("never quotes a previous assignee's private path to a different agent", () => {
  expect(canReferenceChange({ ...change, source_kind: "direct_pair" }, "assignee")).toBe(false);
  expect(canReferenceChange({ ...change, source_kind: "direct_pair" }, "author")).toBe(true);
  expect(canReferenceChange({ ...change, source_kind: "workspace" }, "assignee")).toBe(true);
  expect(canReferenceChange(change, "assignee")).toBe(false);
  expect(canReferenceChange(change, undefined)).toBe(false);
});
