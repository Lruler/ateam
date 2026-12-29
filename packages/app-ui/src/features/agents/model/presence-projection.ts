import type { AgentAvailability, ConversationAgentStatus } from "@ateam/shared";
import type { GlobalPresence } from "../hooks/hooks";
import type { AgentSlotScopeKind, MemberRuntimeStatus } from "./member-runtime-status";
import { t } from "@/lib/i18n";
import { copy } from "@/features/workspaces/delivery-model";

/**
 * THE ONE PLACE A PRESENCE NATIVE STATE BECOMES WORDS (#task:2128).
 *
 * shiki chose an IM-familiar vocabulary — `Online / Away / Offline` — shared by
 * BOTH scopes so a reader learns three words, not two parallel sets (the old
 * per-conversation `Active / Starting / Idle / Crashed`). The two scopes still
 * answer DIFFERENT questions from DIFFERENT authorities and are never merged:
 *
 *  - global (`GlobalPresence`, from availability × the presence clock) — "can
 *    this agent work for me at all";
 *  - per-conversation (`MemberRuntimeStatus`, from the channel runtime slot) —
 *    "is the session serving THIS channel running".
 *
 * A stored runtime row survives host disconnection. Conversation presence must
 * therefore also require live availability before claiming a reachable session.
 * The presence clock still belongs only to the global projection.
 *
 * Both natives are produced by their own leaf (`hooks.ts` / `member-runtime-
 * status.ts`); those leaves classify only and hold NO words. This projection is
 * the single presentation table: every `label`, `tone`, `detail` and accessible
 * name literal lives here and nowhere else, so changing a word is one edit and
 * two agents in the same state can never read differently on different surfaces.
 * A leaf must not import this back — the dependency points one way, native → words.
 */
export type PresenceTone = "online" | "away" | "offline" | "failed" | "membership";

export interface PresenceDisplay {
  /** The visible word. */
  label: string;
  /** Drives the dot colour via {@link PRESENCE_TONE_DOT}. `failed` is its own
   *  tone, NOT `offline`: a crashed session folds its LABEL into `Offline`
   *  (shiki — no fourth word) but must stay visibly and non-visually distinct
   *  from a clean Offline, which is what this tone and {@link a11yLabel} carry. */
  tone: PresenceTone;
  /** The scope-aware sentence for a tooltip / caption. Scope lives ONLY here —
   *  never in the word or the dot — so an agent-scoped agent reads the same word
   *  as a conversation-scoped one, and only the sentence says which session. */
  detail: string;
  /** The accessible name. Equals {@link label} except for a crashed session,
   *  where it carries the failure the folded `Offline` word drops, so the fault
   *  is not conveyed by colour alone (a11y floor, @Cindy / @Alice #task:2128). */
  a11yLabel: string;
  /** A transient state (`Connecting…`). Consumers MAY add a decorative pulse;
   *  it is never the only signal — the word already says it (reduced-motion,
   *  screenshots and screen readers all read the label). */
  pulse: boolean;
}

/** The global presence clock and conversation runtime remain separate inputs.
 *  Availability gates whether a stored session is currently reachable. */
export type PresenceInput =
  | { scope: "global"; presence: GlobalPresence }
  | {
      scope: "conversation";
      runtime: MemberRuntimeStatus;
      availability: AgentAvailability | "unknown";
    };

/** `null` = draw nothing (an unsettled read has no honest word — never a
 *  speculative status). Only the conversation arm has that case (`unknown`); the
 *  global arm is total, so its overload returns a non-null `PresenceDisplay` and
 *  its callers need no null check. */
export function projectPresence(input: {
  scope: "global";
  presence: GlobalPresence;
}): PresenceDisplay;
export function projectPresence(input: {
  scope: "conversation";
  runtime: MemberRuntimeStatus;
  availability: AgentAvailability | "unknown";
}): PresenceDisplay | null;
export function projectPresence(input: PresenceInput): PresenceDisplay | null {
  return input.scope === "global"
    ? projectGlobalPresence(input.presence)
    : projectConversationPresence(input.runtime, input.availability);
}

/** Dot colour per tone. `away` and `offline` share the muted ground — the word
 *  and detail carry their difference, and a grey dot for both avoids a false red
 *  alarm for an agent that will answer on the next message. `failed` is the only
 *  loud one besides `online`, because a crash is the one thing worth a colour. */
export const PRESENCE_TONE_DOT: Record<PresenceTone, string> = {
  online: "bg-success",
  away: "bg-text-muted/50",
  offline: "bg-text-muted/50",
  failed: "bg-error",
  membership: "bg-text-muted/50",
};

function display(
  label: string,
  tone: PresenceTone,
  detail: string,
  extra?: { a11yLabel?: string; pulse?: boolean },
): PresenceDisplay {
  return {
    label,
    tone,
    detail,
    a11yLabel: extra?.a11yLabel ?? label,
    pulse: extra?.pulse ?? false,
  };
}

function projectGlobalPresence(presence: GlobalPresence): PresenceDisplay {
  switch (presence) {
    case "online":
      return display(t("agents.online"), "online", t("agents.thisAgentIsOnline"));
    case "away":
      return display(t("agents.away"), "away", t("agents.thisAgentIsAway"));
    case "offline":
      return display(t("agents.offline"), "offline", t("agents.thisAgentIsOffline"));
  }
}

function projectConversationPresence(
  runtime: MemberRuntimeStatus,
  availability: AgentAvailability | "unknown",
): PresenceDisplay | null {
  if (runtime.kind === "unknown") return null;
  if (runtime.kind === "not_here") {
    return display(t("agents.notHere"), "membership", t("agents.notAMemberOf"));
  }
  if (availability === "unknown") return null;
  if (availability === "offline") return projectGlobalPresence("offline");

  switch (runtime.kind) {
    case "no_session":
      // A member with no slot row: in this channel there is nothing running, so
      // the honest IM word is Offline — not Away, which needs a live-but-idle
      // session. This is the deliberate split from #2123's code, where both this
      // and `session·idle` read `Idle` (@Alice #task:2128 baseline).
      return display(t("agents.offline"), "offline", t("agents.thisChannelHasNo"));
    case "session":
      return projectSession(runtime.status, runtime.scope);
  }
}

function projectSession(
  status: ConversationAgentStatus,
  scope: AgentSlotScopeKind,
): PresenceDisplay {
  switch (status) {
    case "active":
      return display(t("agents.online"), "online", sessionSentence(scope, "online"));
    case "starting":
      return display(t("agents.connecting"), "online", sessionSentence(scope, "starting"), {
        pulse: true,
      });
    case "idle":
      return display(t("agents.away"), "away", sessionSentence(scope, "idle"));
    case "crashed":
      // Label folds into Offline (no fourth word), tone stays `failed`, and the
      // accessible name keeps the fault the word drops.
      return display(t("agents.offline"), "failed", sessionSentence(scope, "failed"), {
        a11yLabel: t("agents.offlineSessionFailed"),
      });
  }
}

/**
 * The detail sentence per scope, as a WHOLE sentence with the predicate
 * interpolated (moved here from `member-runtime-status.ts` so no presentation is
 * left in the leaf — @Cindy / @Alice #task:2128).
 *
 * Not a bare subject + join: the agent-scoped subject ends on an appositive
 * (`, shared across every channel,`) whose closing comma is sentence structure,
 * and a comma at the end of a string constant reads as a typo to the next reader.
 */
function sessionSentence(
  scope: AgentSlotScopeKind,
  state: "online" | "starting" | "idle" | "failed",
): string {
  return t(`agents.sessionState.${scope}.${state}`);
}

/** Directory workload is not an IM presence. Never infer CLI authorization from idle. */
export function agentWorkStatus(
  presence: GlobalPresence | null,
  seats?: readonly { status: ConversationAgentStatus; queue_depth: number }[],
  needsReply = false,
): PresenceDisplay {
  if (!presence)
    return display(
      copy("状态未确认", "Unknown"),
      "membership",
      copy("正在确认主机和成员状态", "Availability is unconfirmed"),
    );
  if (presence === "offline")
    return display(
      copy("暂不可用", "Unavailable"),
      "offline",
      copy("请检查主机连接和 Agent 配置", "Check the host and agent configuration"),
    );
  if (needsReply)
    return display(
      copy("等你答复", "Needs your reply"),
      "away",
      copy("还有未回答的问题", "An unanswered question is waiting"),
    );
  const active = seats?.filter((s) => s.status === "active").length ?? 0;
  const queue = seats?.reduce((n, s) => n + s.queue_depth, 0) ?? 0;
  if (active)
    return display(
      copy(`执行中 · ${active}`, `Active · ${active}`),
      "online",
      queue
        ? copy(`另有 ${queue} 项在排队`, `${queue} more in the queue`)
        : copy("正在执行任务", "Work is in progress"),
    );
  if (seats?.some((s) => s.status === "starting"))
    return display(t("agents.connecting"), "online", copy("正在启动会话", "Starting a session"));
  if (seats?.some((s) => s.status === "crashed"))
    return display(copy("运行异常", "Runtime error"), "failed", t("agents.offlineSessionFailed"));
  if (queue)
    return display(
      copy(`排队中 · ${queue}`, `Queued · ${queue}`),
      "away",
      copy("有任务等待执行", "Work is queued"),
    );
  if (seats?.length)
    return display(
      copy("空闲", "Idle"),
      "online",
      copy("当前没有运行中或排队的任务", "No work is running or queued"),
    );
  return display(
    copy("主机可达", "Reachable"),
    "online",
    copy("主机已连接，尚无会话状态", "Host connected. No session status yet."),
  );
}
