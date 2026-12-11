import type { AgentDto, UserDto } from "@silverhand/shared";
import { describe, expect, it } from "vitest";
import { workspaceCreateInput } from "./create-workspace-dialog";
import type { MemberCandidate } from "./member-search";

const picked: MemberCandidate[] = [
  { kind: "agent", agent: { id: "qa" } as AgentDto },
  { kind: "human", user: { id: "zoe" } as UserDto },
  { kind: "agent", agent: { id: "design" } as AgentDto },
  { kind: "human", user: { id: "alex" } as UserDto },
];

describe("creating one workspace from either entry", () => {
  it("keeps the legacy chat request and the order of the founding roster", () => {
    expect(workspaceCreateInput("  Delivery  ", picked)).toEqual({
      name: "Delivery",
      member_agent_ids: ["qa", "design"],
      member_user_ids: ["zoe", "alex"],
    });
  });

  it("initializes a brief when created from Projects, even with an empty optional goal", () => {
    expect(workspaceCreateInput("Delivery", picked, " ")).toMatchObject({
      project: { goal: "", acceptance: "", links: [] },
      member_agent_ids: ["qa", "design"],
    });
  });
});
