import { expect, it } from "vitest";
import type { MessageDelegationResult } from "@ateam/shared";
import {
  leadFocus,
  changedInputs,
  leadGraphSignals,
  leadTaskGroup,
  workTreeLevels,
} from "./lead-collaboration-state";

type Assignment = MessageDelegationResult["assignments"][number];

function assignment(status: Assignment["status"], delivery: Assignment["delivery"]): Assignment {
  return {
    agent_id: "agent",
    assignee_agent_id: "agent",
    assignee_user_id: null,
    task_id: "task",
    task_number: 5,
    title: "Review documentation",
    created: true,
    status,
    delivery,
  };
}

it("distinguishes tasks received by an Agent from tasks actively being executed", () => {
  const waiting = assignment("todo", "consumed");
  expect(leadTaskGroup(waiting)).toBe("queued");
  expect(leadTaskGroup(assignment("in_review", "consumed"))).toBe("review");
});

it("keeps an undelivered task in view without overriding a later terminal task state", () => {
  const failed = assignment("todo", "failed");
  const done = assignment("done", "failed");
  expect(leadTaskGroup(failed)).toBe("attention");
  expect(leadTaskGroup(assignment("in_progress", "failed"))).toBe("active");
  expect(leadTaskGroup(assignment("in_review", "failed"))).toBe("review");
  expect(leadTaskGroup(done)).toBe("done");
  expect(leadTaskGroup(assignment("closed", "consumed"))).toBe("closed");
});

it("animates each acknowledged collaboration transition separately", () => {
  const queued = assignment("todo", "queued");
  const received = assignment("todo", "consumed");
  const started = assignment("in_progress", "consumed");
  const done = assignment("done", "consumed");
  const reported = { ...done, report_message_id: "reply" };
  const snapshot = (...assignments: Assignment[]) => ({ assignments });
  expect(leadGraphSignals(snapshot(), snapshot(queued))).toEqual([
    { kind: "dispatch", taskId: "task" },
  ]);
  expect(leadGraphSignals(snapshot(queued), snapshot(received))).toEqual([
    { kind: "receipt", taskId: "task" },
  ]);
  expect(leadGraphSignals(snapshot(received), snapshot(started))).toEqual([
    { kind: "working", taskId: "task" },
  ]);
  expect(leadGraphSignals(snapshot(started), snapshot(done))).toEqual([
    { kind: "done", taskId: "task" },
  ]);
  expect(leadGraphSignals(snapshot(done), snapshot(reported))).toEqual([
    { kind: "report", taskId: "task" },
  ]);
  expect(leadGraphSignals(snapshot(reported), snapshot({ ...reported }))).toEqual([]);
});

it("only charges when Lead starts or resumes planning and suppresses dispatch on failure", () => {
  const failed = assignment("todo", "failed");
  expect(leadGraphSignals({ assignments: [] }, { assignments: [failed] })).toEqual([]);
  expect(
    leadGraphSignals(
      { assignments: [], lead: { status: "awaiting_alignment" } },
      { assignments: [], lead: { status: "planning" } },
    ),
  ).toEqual([{ kind: "charge" }]);
});

it("does not attribute the original delivery receipt to a new assignee", () => {
  const before = assignment("todo", "queued");
  const moved = { ...before, assignee_agent_id: "different-agent", delivery: "consumed" as const };
  expect(leadGraphSignals({ assignments: [before] }, { assignments: [moved] })).toEqual([]);
  expect(leadTaskGroup({ ...moved, delivery: "failed" })).toBe("queued");
});

it("lays out parallel inputs, a join and a later task by immutable id", () => {
  const make = (task_id: string, ...ids: string[]) => ({
    ...assignment("todo", "queued"),
    task_id,
    inputs: ids.map((id) => ({ task_id: id, report_message_id: null, released_at: null })),
  });
  const rows = [make("ship", "merge", "qa"), make("copy"), make("merge", "copy", "qa"), make("qa")];
  expect(workTreeLevels(rows).map((level) => level.map((row) => row.task_id))).toEqual([
    ["copy", "qa"],
    ["merge"],
    ["ship"],
  ]);
  expect(workTreeLevels([make("partial", "missing")]).flat()).toHaveLength(1);
});
it("does not animate dispatch before the last input releases the task", () => {
  const input = { task_id: "upstream", report_message_id: null, released_at: null };
  const waiting = { ...assignment("todo", "queued"), inputs: [input] };
  const released = {
    ...waiting,
    inputs: [{ ...input, report_message_id: "report", released_at: 123 }],
  };
  const current = { assignments: [waiting] };
  expect(leadTaskGroup(waiting)).toBe("waiting");
  expect(leadGraphSignals({ assignments: [] }, current)).toEqual([]);
  expect(leadGraphSignals(current, { assignments: [released] })).toEqual([
    { kind: "dispatch", taskId: "task" },
  ]);
  const closed = { ...waiting, status: "closed" as const };
  expect(leadTaskGroup(closed)).toBe("closed");
  expect(leadGraphSignals(current, { assignments: [closed] })).toEqual([]);
});

it("focuses a human decision and marks only branches consuming a superseded report", () => {
  const submitted = { ...assignment("in_review", "consumed"), report_message_id: "new" };
  const queued = {
    ...assignment("todo", "queued"),
    task_id: "next",
    inputs: [{ task_id: "task", report_message_id: null, released_at: null }],
  };
  const consumed = {
    ...assignment("done", "consumed"),
    task_id: "used",
    inputs: [{ task_id: "task", report_message_id: "old", released_at: 1 }],
  };
  const rows = [queued, consumed, submitted];
  expect(leadFocus(rows)).toBe(submitted);
  expect(changedInputs(consumed, rows)).toEqual(["task"]);
  expect(changedInputs(queued, rows)).toEqual([]);
  expect(changedInputs(consumed, [{ ...submitted, report_message_id: null }])).toEqual([]);
});
