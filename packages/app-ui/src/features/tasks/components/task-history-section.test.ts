import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { TaskHistorySection } from "./task-history-section";
import { taskHistoryKey } from "../model/task-detail";
import type { TaskHistoryEntry } from "../hooks/use-task-history";

vi.mock("@/features/users/hooks", () => ({
  useUsersById: () => new Map(),
  makeUserNameResolver: () => () => undefined,
}));
vi.mock("./task-event-person", () => ({
  EventPerson: ({ person }: { person: { name: string } }) =>
    React.createElement("span", null, person.name),
}));
function render(entries: TaskHistoryEntry[]) {
  const client = new QueryClient();
  client.setQueryData(taskHistoryKey("t"), entries);
  try {
    return renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(TaskHistorySection, { taskId: "t" }),
      ),
    );
  } finally {
    client.clear();
  }
}
function entry(id: string): TaskHistoryEntry {
  return {
    id,
    createdAt: 1000,
    meta: {
      subtype: "task_status",
      task_number: 1,
      task_status: "done",
      task_id: "t",
      task_title: "Task",
      task_assignee: null,
      actor: { kind: "user", id, name: id },
    },
  };
}
describe("task history rendering", () => {
  it("shows every event immediately in server order, including equal timestamps", () => {
    const html = render(Array.from({ length: 7 }, (_, index) => entry(`person-${7 - index}`)));
    expect(html.match(/data-task-history-item/g)).toHaveLength(7);
    expect(html.indexOf("person-7")).toBeLessThan(html.indexOf("person-1"));
    expect(html).not.toContain("aria-expanded");
  });
  it("keeps legacy status events visible without inventing an actor", () => {
    const html = render([
      {
        id: "legacy",
        createdAt: 1000,
        meta: {
          subtype: "task_status",
          task_number: 1,
          task_status: "done",
        },
      },
    ]);
    expect(html).toContain("data-task-history-item");
    expect(html).toContain("data-task-history-status");
    expect(html).not.toContain("data-task-event-actor");
  });
  it("omits an empty timeline", () => {
    expect(render([])).toBe("");
  });
});
