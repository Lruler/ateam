import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { TaskSummaryDto } from "@ateam/shared";
import { t } from "@/lib/i18n";
import type { TaskStage } from "@/navigation/project-studio";
import { boardCountLabel } from "../model/board-authority";
import type { BoardColumnRead } from "../hooks/use-board";
import { FIRST_COLUMN_WINDOW } from "../model/column-window";
import type { BoardAuthority, BoardCounts } from "../model/board-authority";
import { TaskBoardColumns, type TaskBoardView } from "./task-board-columns";

it("uses the same review state for the board filter, lanes, badges and chat", () => {
  for (const label of [
    t("tasks.inReview"),
    t("tasks.badge.inReview"),
    t("conversationShell.taskReview"),
  ]) {
    expect(label.toLowerCase()).toBe(t("taskPage.forReview").toLowerCase());
  }
});

const noop = () => {};
const unread: BoardColumnRead = {
  items: [],
  isLoading: false,
  isError: false,
  atEnd: true,
  isFetching: false,
  identity: "",
  dataUpdatedAt: 0,
  errorUpdateCount: 0,
  refetch: noop,
};

function render(
  items: TaskSummaryDto[] = [],
  workspaceNames?: ReadonlyMap<string, string>,
  canWriteTask?: (task: TaskSummaryDto) => boolean,
  counts: BoardAuthority<BoardCounts> = { known: false, failed: false },
  view: TaskBoardView = "list",
  stage?: TaskStage,
) {
  return renderToStaticMarkup(
    createElement(TaskBoardColumns, {
      view,
      onViewChange: noop,
      stage,
      onStageChange: stage ? noop : undefined,
      columns: {
        todo: { ...unread, items: items.filter((item) => item.status === "todo") },
        in_progress: unread,
        in_review: { ...unread, items: items.filter((item) => item.status === "in_review") },
        done: unread,
        closed: unread,
      },
      counts,
      workspaceNames,
      window: FIRST_COLUMN_WINDOW,
      isCollapsed: (status) =>
        stage && stage !== "all"
          ? stage !== status
          : view === "board"
            ? status === "done" || status === "closed"
            : status !== "todo" || items.length === 0,
      onToggleCollapse: noop,
      onGrow: noop,
      onOpenTask: noop,
      canWriteTask,
      onStatusChange: noop,
    }),
  );
}

it("places in-flight work first and never treats unknown totals as zero", () => {
  const html = render();
  expect(html.match(/data-status="[^"]+"/g)).toEqual([
    'data-status="in_progress"',
    'data-status="in_review"',
    'data-status="todo"',
    'data-status="done"',
    'data-status="closed"',
  ]);
  expect(html.match(/>–<\/span>/g)).toHaveLength(10);
  expect(html).not.toContain(t("taskPage.noTasks"));
});

it("uses authoritative totals for the chart and leaves empty status groups out of the list", () => {
  const counts = { todo: 3, in_progress: 0, in_review: 1, done: 0, closed: 0 };
  const html = render([], undefined, undefined, { known: true, value: counts });
  expect(html).toContain(t("taskPage.totalCount", { count: 4 }));
  expect(html.match(/data-tasks-column-header=/g)).toHaveLength(2);
  expect(html.match(/class="task-progress-segment"/g)).toHaveLength(2);
  expect(html).toContain(t("taskPage.progressJump", { status: t("tasks.todo"), count: 3 }));
  const empty = render([], undefined, undefined, {
    known: true,
    value: { ...counts, todo: 0, in_review: 0 },
  });
  expect(empty).toContain(t("taskPage.noTasks"));
  expect(empty).not.toContain("data-tasks-column-header");
  const failure = render([], undefined, undefined, { known: false, failed: true });
  expect(failure).toContain(t("taskPage.progressUnavailable"));
  expect(failure).not.toContain(t("taskPage.totalCount", { count: 0 }));
});

it("keeps the three active lanes available in Board view and shows populated terminal lanes", () => {
  const html = render(
    [],
    undefined,
    undefined,
    {
      known: true,
      value: { todo: 0, in_progress: 0, in_review: 1, done: 2, closed: 0 },
    },
    "board",
  );
  expect(html).toContain('data-task-view="board"');
  expect(html.match(/data-status="[^"]+"/g)).toEqual([
    'data-status="todo"',
    'data-status="in_progress"',
    'data-status="in_review"',
    'data-status="done"',
  ]);
  expect(html.split(t("tasks.emptyColumn"))).toHaveLength(2);
});

it("shows each aggregate task's project even when projects share task numbers and channel names", () => {
  const row = (id: string, place: TaskSummaryDto["place"]): TaskSummaryDto => ({
    id,
    place,
    title: id,
    task_number: 1,
    thread_root_id: null,
    status: "todo",
    assignee: null,
    creator: { type: "user", id: "me", name: "Me" },
    created_at: 0,
    closed_at: null,
  });
  const atlas = row("Atlas title", {
    kind: "workspace",
    workspace_id: "atlas",
    conversation_id: "atlas-room",
    channel_name: "Review",
  });
  const field = row("Field title", {
    kind: "workspace",
    workspace_id: "field",
    conversation_id: "field-room",
    channel_name: "Review",
  });
  const direct = row("Direct title", {
    kind: "direct_pair",
    conversation_id: "pair",
    pair_key: "pair-key",
  });
  const names = new Map([
    ["atlas", "Project Atlas"],
    ["field", "Project Field"],
  ]);
  const aggregate = render([atlas, field, direct], names);

  const projects = [
    ...aggregate.matchAll(/<span data-task-row-project="true" dir="auto">([^<]+)<\/span>/g),
  ];
  expect(projects.map((match) => match[1])).toEqual([
    "Project Atlas",
    "Project Field",
    t("taskPage.privateTasks"),
  ]);
  expect(aggregate).toContain('data-task-id="Atlas title"');
  expect(aggregate).toContain('data-task-id="Field title"');
  expect(aggregate).toContain('data-task-id="Direct title"');
  expect(render([atlas])).not.toContain("data-task-row-project");
  const priorCounts = { todo: 0, in_progress: 0, in_review: 0, done: 0, closed: 0 };
  const recentTask = render([atlas], names, undefined, { known: true, value: priorCounts });
  expect(recentTask).toContain('data-task-id="Atlas title"');
  expect(recentTask).not.toContain(t("taskPage.noTasks"));

  const writesAreAllowed = (task: TaskSummaryDto) => task.place.kind !== "direct_pair";
  const readOnly = render([direct], undefined, writesAreAllowed);
  const writable = render([atlas], undefined, writesAreAllowed);
  const statusLabel = t("tasks.changeStatusCurrent", { status: t("tasks.badge.todo") });
  expect(readOnly).toContain(t("tasks.openTaskDetail"));
  expect(readOnly).toContain('<span data-task-status="todo"');
  expect(readOnly).not.toContain(statusLabel);
  expect(readOnly).not.toMatch(/<div data-task-row="true"[^>]*data-state="closed"/);
  expect(writable).toContain(statusLabel);
  expect(writable).toMatch(/<div data-task-row="true"[^>]*data-state="closed"/);
});

it.each(["board", "list"] as const)(
  "filters %s by review status and counts every page exactly once",
  (view) => {
    const task: TaskSummaryDto = {
      id: "pending-dm",
      place: { kind: "direct_pair", conversation_id: "room", pair_key: "p" },
      title: "Review the proposal",
      task_number: 1,
      thread_root_id: null,
      status: "in_review",
      assignee: null,
      creator: { type: "user", id: "me", name: "Me" },
      created_at: 0,
      closed_at: null,
    };
    const items: TaskSummaryDto[] = [
      task,
      {
        ...task,
        id: "pending-project",
        place: {
          kind: "workspace",
          workspace_id: "team",
          conversation_id: "review",
          channel_name: "Group",
        },
      },
      { ...task, id: "elsewhere", status: "todo" },
    ];
    const counts = { todo: 1, in_progress: 0, in_review: 79, done: 3, closed: 0 };
    const html = render(
      items,
      new Map([["team", "Studio"]]),
      undefined,
      { known: true, value: counts },
      view,
      "in_review",
    );
    expect(html.match(/data-task-stage-filter="[^"]+"/g)).toHaveLength(4);
    expect(html).toContain('data-task-stage-filter="in_review" aria-pressed="true"');
    expect(html).toContain('class="task-review-total">79</span>');
    expect(html).toContain(t("taskPage.privateTasks"));
    expect(html).toContain("Studio");
    expect(html).toContain('data-task-id="pending-project"');
    expect(html).toContain('data-task-id="pending-dm"');
    expect(html).not.toContain("elsewhere");
    expect(html).not.toContain("data-tasks-column-header");
    const all = render(items, undefined, undefined, { known: true, value: counts }, view, "all");
    expect(all).toContain('data-task-stage-filter="all" aria-pressed="true"');
    expect(all).toContain('data-task-id="elsewhere"');
    const done = render([], undefined, undefined, { known: true, value: counts }, view, "done");
    expect(done.match(/data-status="[^"]+"/g)).toEqual(['data-status="done"']);
    const empty = render(
      [],
      undefined,
      undefined,
      { known: true, value: { ...counts, in_review: 0 } },
      view,
      "in_review",
    );
    expect(empty).toContain(t("taskPage.noReviews"));
    const unknown = render(
      [],
      undefined,
      undefined,
      { known: false, failed: true },
      view,
      "in_review",
    );
    expect(unknown).toContain('class="task-review-total">' + boardCountLabel(null) + "</span>");
    expect(unknown).not.toContain(t("taskPage.noReviews"));
  },
);
