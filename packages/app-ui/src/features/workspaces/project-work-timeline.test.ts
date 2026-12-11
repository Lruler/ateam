import { describe, expect, it } from "vitest";
import {
  buildWorkTimeline,
  timelineDayBounds,
  type ProjectWorkChange,
  type ProjectTaskEvent,
} from "./project-work-timeline";

function file(id: string, at: number, props: Partial<ProjectWorkChange> = {}): ProjectWorkChange {
  return {
    id,
    at,
    started_at: at - 100,
    agent_id: "agent",
    agent_name: "Developer",
    channel_id: "channel",
    channel_title: "Implementation",
    kind: "edit",
    path: id + ".ts",
    patch: null,
    before: "old",
    after: "new",
    truncated: false,
    ...props,
  };
}

describe("project progress timeline", () => {
  it("counts one operation across midnight and lists uploads and commits as outputs", () => {
    const yesterday = new Date(2026, 10, 10, 23, 59).getTime();
    const today = new Date(2026, 10, 11, 0, 1).getTime();
    const days = buildWorkTimeline(
      [
        file("first", yesterday, { operation_id: "patch" }),
        file("last", today, { operation_id: "patch" }),
        file("report", today + 1, { kind: "upload", attachment_id: "report" }),
        file("separate", yesterday, { operation_id: "other" }),
        file("old", new Date(2026, 10, 4, 23, 59).getTime()),
      ],
      today + 3,
      [
        {
          id: "commit-result",
          at: today + 2,
          agent_id: "agent",
          agent_name: "Developer",
          channel_id: "channel",
          channel_title: "Implementation",
          title: "Save version history",
          repository: "project",
        },
      ],
    );
    expect(days).toHaveLength(7);
    expect(days[0]!.date).toBe(new Date(2026, 10, 5).getTime());
    expect(days.flatMap((day) => day.items).map((item) => item.id)).toEqual([
      "change:other",
      "commit:commit-result",
      "artifact:report",
      "change:patch",
    ]);
    expect(days.at(-1)).toMatchObject({
      items: [
        { kind: "commit" },
        { kind: "artifact" },
        { kind: "change", at: today, files: [{ id: "first" }, { id: "last" }] },
      ],
    });
  });

  it("keeps every recorded fragment while grouping operations by their runtime turn", () => {
    const now = new Date(2026, 10, 11, 20, 7).getTime();
    const context = { message_id: "message", thread_root_id: null };
    const edits = [
      file("first", now - 400, {
        path: "src/index.ts",
        turn_id: "one",
        operation_id: "edit-1",
        source_message: context,
      }),
      file("second", now - 300, {
        path: "src/index.ts",
        turn_id: "one",
        operation_id: "edit-2",
        source_message: context,
      }),
      file("third", now - 200, {
        path: "test/index.ts",
        turn_id: "one",
        operation_id: "edit-3",
        source_message: context,
      }),
      file("fourth", now - 100, {
        path: "src/index.ts",
        turn_id: "two",
        operation_id: "edit-4",
        source_message: context,
      }),
    ];

    const commit = {
      ...edits[0]!,
      id: "commit",
      title: "Deliver the change",
      repository: null,
      at: now - 180,
    };
    const task: ProjectTaskEvent = {
      ...edits[0]!,
      id: "review",
      title: "Rollback",
      task_id: "task",
      number: 2,
      kind: "task_in_review",
      at: now - 150,
    };
    const handoff: ProjectTaskEvent = {
      ...task,
      id: "handoff",
      kind: "task_handoff",
      at: now - 120,
      handoff: { from_agent_id: "other", from_agent_name: "Other", from_event_id: task.id },
    };
    expect(buildWorkTimeline(edits, now, [commit], [task, handoff]).at(-1)?.items).toMatchObject([
      { kind: "turn", at: now - 100, files: [edits[3]] },
      { kind: "task", id: "task:handoff", task: handoff },
      {
        kind: "turn",
        at: now - 150,
        files: edits.slice(0, 3),
        commits: [commit],
        tasks: [task],
      },
    ]);
  });

  it("keeps two task slices separate even in a single private turn and operation", () => {
    const now = new Date(2026, 10, 11, 12).getTime();
    const first = { id: "task-1", number: 1, title: "Rollback" };
    const second = { id: "task-2", number: 2, title: "Configure" };
    const context = {
      source_kind: "direct_pair" as const,
      channel_id: "private-pair",
      turn_id: "same-turn",
      operation_id: "same-operation",
    };
    const items = buildWorkTimeline(
      [
        file("a", now - 3, { ...context, task: first }),
        file("b", now - 2, { ...context, task: second }),
        file("c", now - 1, { ...context, task: first }),
        file("unassigned", now - 1, { ...context, source_kind: "workspace" }),
      ],
      now,
    ).at(-1)?.items;
    expect(items).toHaveLength(3);
    const byTask = new Map(items?.map((item) => [item.taskRef?.id, item]));
    expect(byTask.get(first.id)).toMatchObject({
      kind: "turn",
      sourceKind: "direct_pair",
      taskRef: first,
      files: [{ id: "a" }, { id: "c" }],
    });
    expect(byTask.get(second.id)).toMatchObject({
      kind: "turn",
      sourceKind: "direct_pair",
      taskRef: second,
      files: [{ id: "b" }],
    });
    expect(byTask.get(undefined)).toMatchObject({
      kind: "turn",
      sourceKind: "workspace",
      files: [{ id: "unassigned" }],
    });
  });

  it("keeps distinct edits to the same file separate without a shared operation ID", () => {
    const now = new Date(2026, 10, 11, 12).getTime();
    const today = buildWorkTimeline(
      [file("a", now, { path: "same.ts" }), file("b", now, { path: "same.ts" })],
      now,
    ).at(-1);
    expect(today?.items).toHaveLength(2);
  });
});

describe("swimlane time range", () => {
  it("keeps late events in view without extending the axis into the following day", () => {
    const beforeMidnight = new Date(2026, 10, 11, 23, 59).getTime();
    const midnight = new Date(2026, 10, 12).getTime();
    const day = buildWorkTimeline([file("last", beforeMidnight)], beforeMidnight).at(-1)!;
    expect(timelineDayBounds(day)).toEqual({
      startAt: new Date(2026, 10, 11, 22).getTime(),
      endAt: midnight,
    });
  });

  it("spans every event in the chosen day, preserving space on either side", () => {
    const first = new Date(2026, 10, 11, 9, 40).getTime();
    const last = new Date(2026, 10, 11, 16, 10).getTime();
    const day = buildWorkTimeline([file("first", first), file("last", last)], last).at(-1)!;
    expect(timelineDayBounds(day)).toEqual({
      startAt: new Date(2026, 10, 11, 9).getTime(),
      endAt: new Date(2026, 10, 11, 17).getTime(),
    });
  });
});
