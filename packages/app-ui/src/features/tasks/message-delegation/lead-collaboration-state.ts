import type { MessageDelegationResult } from "@ateam/shared";

type Assignment = MessageDelegationResult["assignments"][number];
type LeadStatus = NonNullable<MessageDelegationResult["lead"]>["status"];

export const leadPhaseLabels = {
  planning: "conversationShell.leadMilestoneSplitting",
  proposal_ready: "conversationShell.leadReadyToResume",
  awaiting_alignment: "conversationShell.leadAwaitingAlignment",
  dispatched: "conversationShell.dispatched",
  failed: "conversationShell.leadCollaborationFailed",
} as const satisfies Record<LeadStatus, string>;

export const leadTaskGroups = [
  "queued",
  "active",
  "review",
  "done",
  "attention",
  "closed",
] as const;
export type LeadTaskGroup = (typeof leadTaskGroups)[number];

export function ownsOriginalDelivery(row: Assignment): boolean {
  return row.assignee_agent_id === row.agent_id;
}

export function leadTaskGroup(row: Assignment): LeadTaskGroup {
  if (row.status === "done" || row.status === "closed") return row.status;
  if (row.status === "todo" && ownsOriginalDelivery(row) && row.delivery === "failed")
    return "attention";
  if (row.status === "in_review") return "review";
  if (row.status === "in_progress") return "active";
  return "queued";
}

type TaskSignal = "dispatch" | "receipt" | "working" | "done" | "report";
export type LeadGraphSignal = { kind: "charge" } | { kind: TaskSignal; taskId: string };

/** Only a newly observed fact can animate. A task's status never implies a report. */
export function leadGraphSignals(
  previous: MessageDelegationResult,
  next: MessageDelegationResult,
): LeadGraphSignal[] {
  const signals: LeadGraphSignal[] = [];
  if (next.lead?.status === "planning" && previous.lead?.status !== "planning") {
    signals.push({ kind: "charge" });
  }
  const tasks = new Map(previous.assignments.map((row) => [row.task_id, row]));
  for (const row of next.assignments) {
    const prior = tasks.get(row.task_id);
    const taskId = row.task_id;
    if (
      ownsOriginalDelivery(row) &&
      row.delivery !== "failed" &&
      (!prior || prior.delivery === "failed")
    ) {
      signals.push({ kind: "dispatch", taskId });
    }
    if (
      ownsOriginalDelivery(row) &&
      row.delivery === "consumed" &&
      prior?.delivery !== "consumed"
    ) {
      signals.push({ kind: "receipt", taskId });
    }
    if (row.status === "in_progress" && prior?.status !== "in_progress") {
      signals.push({ kind: "working", taskId });
    }
    if (row.status === "done" && prior?.status !== "done") {
      signals.push({ kind: "done", taskId });
    }
    if (row.report_message_id && row.report_message_id !== prior?.report_message_id) {
      signals.push({ kind: "report", taskId });
    }
  }
  return signals;
}
