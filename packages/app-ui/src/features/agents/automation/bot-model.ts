import { buildCommand, type Draft, type Rule } from "./automation-model";
export const phaseLabels = {
  queued: "teamWork.botQueued",
  working: "teamWork.botWorking",
  decision: "teamWork.botDecision",
  external: "teamWork.botExternal",
  recovery: "teamWork.botRecover",
  review: "teamWork.botReview",
  accepted: "teamWork.botAccepted",
  stopped: "teamWork.botStopped",
} as const;
export type Phase = keyof typeof phaseLabels;
export const actionLabels = {
  accept: "teamWork.botAccept",
  return: "teamWork.botReturn",
  continue: "teamWork.botContinue",
  reassign: "teamWork.botReassign",
  stop: "teamWork.botStop",
} as const;
export type Choice = keyof typeof actionLabels;
export type Attempt = {
  task: string;
  number: number;
  version: number;
  agent: string;
  stage: "work" | "verify";
  state: string;
  report: string | null;
  message: string | null;
  at: number;
};
export type Run = {
  id: string;
  rule: string;
  revision: number;
  evidence?: string | null;
  phase: Phase;
  stage: "work" | "verify";
  worker: string;
  at: number;
  attempts: Attempt[];
};
export type Signal = {
  kind: "question" | "notice" | "review";
  room: string;
  object: string;
  workspace: string | null;
  thread: string | null;
  at: number;
};
export type Assignment = { owner: string; rule: Rule; runs: Run[] };
export type Resolve = {
  action: "resolve";
  id: string;
  revision: number;
  evidence?: string | null;
  choice: Choice;
  worker?: string;
  note?: string;
};
export function commission(draft: Draft, reviewer: string, preview: boolean) {
  return {
    ...buildCommand(draft, preview),
    action: "commission" as const,
    reviewer,
    quota: draft.cadence === -1 ? 1 : draft.quota,
  };
}
export function decisionCount(phases: Phase[]) {
  return phases.filter((x) => x === "review" || x === "decision").length;
}
export function availableActions(phase: Phase, _paused: boolean, exhausted: boolean): Choice[] {
  if (phase === "accepted" || phase === "stopped") return [];
  const options: Choice[] = [];
  // Pausing a rule only affects future runs. The current delivery remains actionable.
  {
    if (phase === "review") options.push("accept");
    if (!exhausted) {
      if (phase === "review") options.push("return");
      if (["decision", "external", "recovery"].includes(phase)) options.push("continue");
      options.push("reassign");
    }
  }
  return [...options, "stop"];
}
