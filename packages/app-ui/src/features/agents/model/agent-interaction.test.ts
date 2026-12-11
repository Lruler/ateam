import { describe, expect, it } from "vitest";
import type {
  AgentRuntimeParticipation,
  AgentRuntimeSeatDto,
  AgentRuntimeStateDto,
} from "@silverhand/shared";
import {
  agentChannelTargets,
  agentRunAction,
  agentSeatForConversation,
} from "./agent-interaction";

const channel = (id: string, closed = false): AgentRuntimeParticipation => ({
  conversation_id: id,
  channel_id: id,
  channel_title: id,
  workspace_id: "workspace",
  workspace_name: "workspace",
  conversation_placement_kind: "workspace",
  conversation_roster_policy: "open",
  closed_at: closed ? 1 : null,
});
const seat = (
  conversationId: string,
  status: AgentRuntimeSeatDto["status"] = "idle",
): AgentRuntimeSeatDto => ({
  scope: { kind: "conversation", conversation_id: conversationId },
  generation: 1,
  status,
  pid: null,
  cli_session_id: "saved-session",
  focus: null,
  queue_depth: 0,
});
const state = (
  rows: AgentRuntimeParticipation[],
  seats: AgentRuntimeSeatDto[] = [],
): AgentRuntimeStateDto => ({
  visible_participations: rows,
  participations: [...rows, channel("hidden")],
  seats,
});

describe("Agent page interaction targets", () => {
  it("uses viewer-readable open channels, never hidden, closed or private-pair targets", () => {
    expect(agentChannelTargets(undefined)).toEqual([]);
    expect(
      agentChannelTargets(
        state([
          channel("open"),
          channel("closed", true),
          { ...channel("private"), workspace_id: null, conversation_placement_kind: "direct_pair" },
        ]),
      ).map((row) => row.conversation_id),
    ).toEqual(["open"]);
  });

  it("selects the owned runtime seat rather than the presentation focus", () => {
    const global: AgentRuntimeSeatDto = {
      ...seat("a", "active"),
      scope: { kind: "agent" },
      focus: { kind: "conversation", conversation_id: "b" },
    };
    const runtime = state([channel("a"), channel("b")], [seat("a"), seat("b", "crashed"), global]);
    expect(agentSeatForConversation("conversation", runtime, "b")?.status).toBe("crashed");
    expect(agentSeatForConversation("conversation", runtime, "missing")).toBeUndefined();
    expect(agentSeatForConversation("agent", runtime, "a")).toBe(global);
  });

  it("preserves saved sessions and offers a recovery action after stop or failure", () => {
    expect(agentRunAction(undefined)).toBe("start");
    expect(agentRunAction({ ...seat("a"), cli_session_id: null })).toBe("start");
    expect(agentRunAction(seat("a"))).toBe("resume");
    expect(agentRunAction(seat("a", "crashed"))).toBe("retry");
    expect(agentRunAction(seat("a", "starting"))).toBe("stop");
    expect(agentRunAction(seat("a", "active"))).toBe("stop");
  });

});
