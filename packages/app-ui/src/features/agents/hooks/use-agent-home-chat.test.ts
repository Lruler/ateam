import { describe, expect, it } from "vitest";
import { agentHomeChat } from "./use-agent-home-chat";

type Channel = Parameters<typeof agentHomeChat>[1][number];

function makeChannel(id: string, attributes: Partial<Channel> = {}): Channel {
  return {
    id,
    workspace_id: "home",
    placement_kind: "workspace",
    roster_policy: "fixed",
    visibility: "private",
    closed_at: null,
    archived_at: null,
    is_member: true,
    ...attributes,
  };
}

describe("an Agent's private home chat", () => {
  it("opens the preferred authorized private conversation regardless of directory sort", () => {
    const home = { id: "home", dm_channel_ids: ["first", "second"] };
    expect(agentHomeChat(home, [
      makeChannel("second"),
      makeChannel("first"),
    ])).toEqual({ workspaceId: "home", conversationId: "first" });
  });

  it("skips closed, archived, foreign, public and non-member conversations", () => {
    const channels = [
      makeChannel("closed", { closed_at: 1 }),
      makeChannel("archived", { archived_at: 1 }),
      makeChannel("foreign", { workspace_id: "another-project" }),
      makeChannel("direct-pair", { placement_kind: "direct_pair" }),
      makeChannel("public", { visibility: "public" }),
      makeChannel("not-a-member", { is_member: false }),
      makeChannel("unknown-membership", { is_member: undefined }),
    ];
    const home = { id: "home", dm_channel_ids: channels.map((channel) => channel.id) };
    expect(agentHomeChat(home, channels)).toBeNull();
  });
});
