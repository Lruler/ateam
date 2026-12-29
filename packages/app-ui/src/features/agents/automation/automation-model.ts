import type { commission, Resolve, Run, Signal } from "./bot-model";
export const triggers = [
  [0, "teamWork.after"],
  [3600, "teamWork.hour"],
  [86400, "teamWork.day"],
  [604800, "teamWork.week"],
] as const;
export const outcomes = {
  pending: "agents.schedulePending",
  firing: "agents.scheduleFiring",
  cancelled: "agents.cancelled2",
  done: "agents.done",
  failed: "agents.failed2",
  skipped: "teamWork.skipped",
  queued: "agents.schedulePending",
} as const;
export type Draft = {
  conversation: string;
  source: string | null;
  task_number: number | null;
  title: string;
  instruction: string;
  cadence: number;
  quota: number;
  key: string;
  cron?: string | null;
  timezone?: string | null;
  steps?: import("@/features/tasks/message-delegation/step-editor").Step[];
};
export type Rule = Omit<Draft, "key" | "instruction"> & {
  id: string;
  workspace?: string;
  channel?: string;
  history?: {
    message: string;
    at: number;
    planned_at: number;
    total: number;
    done: number;
    delivered?: number;
    pending?: number;
    failed?: number;
  }[];
  reviewer?: string | null;
  instruction?: string;
  once_only?: boolean;
  paused: boolean;
  consumed: number;
  last_at: number | null;
  schedule_id: string | null;
  next_at: number | null;
  problem: string | null;
  failures: number;
  outcome: keyof typeof outcomes | null;
};
export type Result = {
  runs?: Run[];
  attention?: Signal[];
  rules: Rule[];
  changed: boolean;
  next: number | null;
};
export type Command =
  | Resolve
  | ReturnType<typeof commission>
  | ({ action: "create"; preview: boolean } & Draft)
  | { action: "pause"; id: string; paused: boolean }
  | { action: "list" };
export type Starter = "retest" | "digest" | "check";
export const starters = {
  retest: {
    title: "teamWork.retest",
    brief: "teamWork.draftReview",
    action: "teamWork.onDelivery",
    cadence: 0,
  },
  digest: {
    title: "teamWork.digest",
    brief: "teamWork.digestBrief",
    action: "teamWork.day",
    cadence: 86400,
  },
  check: {
    title: "teamWork.hourCheck",
    brief: "teamWork.hourBrief",
    action: "teamWork.hour",
    cadence: 3600,
  },
} as const;
export type RuleContext = { number: number; source: string; channel: string };
export function contextForTask(params: URLSearchParams): RuleContext | "invalid" | null {
  const raw = params.get("example"),
    source = params.get("source"),
    channel = params.get("channel");
  if (raw === null) return source || channel || params.has("fromTask") ? "invalid" : null;
  if (
    !source ||
    !channel ||
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(Number(raw)) ||
    Number(raw) < 1
  )
    return "invalid";
  return { number: Number(raw), source, channel };
}
type Participant = { id: string; created_by_user_id: string };
export function chooseActors(
  agents: readonly Participant[],
  viewer: string | null,
  from: string | null,
  requested: string | null,
) {
  const mine = agents.filter((a) => a.created_by_user_id === viewer && a.id !== from);
  const executor = (requested ? mine.find((a) => a.id === requested) : mine[0])?.id ?? null;
  const source =
    (from ? agents.find((a) => a.id === from) : agents.find((a) => a.id !== executor))?.id ?? null;
  return { executor, source };
}
export function buildCommand(draft: Draft, preview: boolean) {
  return {
    ...draft,
    title: draft.title.trim(),
    instruction: draft.instruction.trim(),
    source: draft.cadence === 0 ? draft.source : null,
    task_number: draft.cadence === 0 ? draft.task_number : null,
    preview,
    action: "create" as const,
  };
}
export function ruleState(
  rule: Pick<Rule, "cadence" | "consumed" | "quota" | "paused" | "outcome">,
) {
  const queued = rule.outcome === "pending" || rule.outcome === "firing";
  if (!queued && (rule.consumed >= rule.quota || (rule.cadence > 0 && !!rule.outcome)))
    return "ended";
  return rule.paused ? "paused" : "active";
}
