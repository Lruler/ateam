import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessageDelegationResult } from "@ateam/shared";
import { expect, it } from "vitest";
import { t } from "@/lib/i18n";
import { LeadCollaborationGraph } from "./lead-collaboration-graph";

type Assignment = MessageDelegationResult["assignments"][number];
function task(id: string, number: number, extra: Partial<Assignment> = {}): Assignment {
  return {
    task_id: id,
    task_number: number,
    title: id,
    agent_id: id,
    assignee_agent_id: id,
    assignee_user_id: null,
    owner_name: id,
    assigner_name: "Luna",
    status: "todo",
    delivery: "queued",
    created: true,
    ...extra,
  };
}

function render(...assignments: Assignment[]) {
  return renderToStaticMarkup(
    createElement(LeadCollaborationGraph, {
      snapshot: { assignments },
      members: new Map(),
      avatars: new Map(),
      lead: undefined,
      openTask: () => {},
    }),
  );
}

it("traces only direct inputs and recipients of the initial waiting task", () => {
  const html = render(
    task("design", 1, { status: "done", report_message_id: "draft" }),
    task("check", 2, { status: "in_progress" }),
    task("publish", 3, {
      inputs: [
        { task_id: "design", report_message_id: "draft", released_at: null },
        { task_id: "check", report_message_id: null, released_at: null },
      ],
    }),
    task("archive", 4, {
      inputs: [{ task_id: "publish", report_message_id: null, released_at: null }],
    }),
    task("unrelated", 5),
  );
  expect(html).toMatch(
    /data-graph-task="publish"[^>]+data-highlighted="true"[^>]+aria-pressed="true"/,
  );
  expect(html.match(/data-related="input"/g)).toHaveLength(2);
  expect(html).toMatch(/data-graph-task="archive"[^>]+data-related="output"/);
  expect(html).not.toMatch(/data-graph-task="unrelated"[^>]+data-related/);
  expect(html).toContain(t("conversationShell.workAssigned", { name: "Luna" }));
  expect(html).toContain(t("conversationShell.workReady"));
  expect(html).toContain(t("conversationShell.workMissing"));
  expect(html).not.toContain(t("conversationShell.workSaved"));
  expect(html).toContain(t("conversationShell.leadCompletedTasks", { n: 1, total: 5 }));
});
it("distinguishes delivered results and handles older direct assignments", () => {
  const html = render(
    task("source", 1, { status: "done", report_message_id: "final" }),
    task("sink", 2, {
      inputs: [{ task_id: "source", report_message_id: "final", released_at: 10 }],
    }),
  );
  expect(html).toContain(t("conversationShell.workSaved"));
  expect(render(task("legacy", 1))).not.toContain("data-related");
  expect(render()).not.toContain("data-highlighted");
});
