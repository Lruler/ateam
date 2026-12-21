import { describe, expect, it } from "vitest";
import type { AgentDto, MemberDto } from "@ateam/shared";
import {
  handoffCandidates,
  handoffAttachments,
  handoffContent,
  isPrivateRecipient,
} from "./handoff";

describe("private handoff", () => {
  it("excludes the source peer, users' other profiles and unavailable agents", () => {
    const available = {
      id: "other",
      created_by_user_id: "me",
      materialization_status: "active",
    } as AgentDto;
    expect(
      handoffCandidates(
        [
          available,
          { ...available, id: "peer" },
          { ...available, id: "deleted", deletion_started_at: 42 },
          { ...available, id: "foreign", created_by_user_id: "else" },
        ],
        "me",
        "peer",
      ),
    ).toEqual([available]);
    expect(handoffCandidates([available], null, null)).toEqual([]);
  });
  it("requires the exact private roster when sending to a conversation-scoped agent", () => {
    const roster: MemberDto[] = [
      {
        kind: "agent",
        agent_id: "other",
        name: "second",
        display_name: "Second",
        runtime: "codex",
      },
      { kind: "human", user_id: "me", name: "me", display_name: "Me", avatar_url: null },
    ];
    expect(isPrivateRecipient(roster, "me", "other")).toBe(true);
    expect(isPrivateRecipient(roster, "me", "peer")).toBe(false);
    expect(isPrivateRecipient([...roster, roster[0]!], "me", "other")).toBe(false);
  });
  it("shares just the checked body and typed text, with no hidden transcript", () => {
    expect(handoffContent("private", false, " Summary ")).toBe("Summary");
    expect(handoffContent("private", false, "")).toBe("");
    expect(handoffContent("keep this", true, "check")).toBe("check\n\nkeep this");
  });
  it("keeps original file numbering and shares no files implicitly", () => {
    const files = ["a", "b"].map((id) => ({
      id,
      filename: id + ".png",
      size: 20,
      content_type: "image/png",
    }));
    expect(handoffAttachments(files, new Set())).toEqual([]);
    expect(handoffAttachments(files, new Set(["b", "unrelated"]))).toEqual([
      { attachment: files[1], label: "Image #2" },
    ]);
  });
});
