import type { AgentDto, UserDto } from "@ateam/shared";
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

it("submits just the selected repository identities and no machine paths or grant tokens", async () => {
  const { selectedProjectRepositories } = await import("./local-workspace-picker");
  const repo = { id: "r", name: "api", url: "https://example.org/team/api", root_commit: null };
  const selection = selectedProjectRepositories(
    {
      token: "secret",
      name: "local",
      path: "/private/project",
      truncated: false,
      repositories: [
        { key: "k1", name: "api", repository: repo, changedFiles: 3, branch: "feature" },
        { key: "k2", name: "web", repository: { ...repo, id: "2" }, changedFiles: 0, branch: null },
      ],
    },
    ["k1"],
  );
  const input = workspaceCreateInput("Delivery", picked, undefined, selection);
  expect(input.project).toEqual({ goal: "", acceptance: "", links: [], repositories: [repo] });
  expect(JSON.stringify(input)).not.toMatch(/secret|private|feature|k2/);
});
