import { describe, expect, it } from "vitest";
import { agentHomePrivateChannels, isStarredAt, partitionRailWorkspaces } from "./home-grouping";

describe("isStarredAt", () => {
  it("treats a timestamp as starred, null/undefined as not", () => {
    expect(isStarredAt(123)).toBe(true);
    expect(isStarredAt(0)).toBe(true); // a real (epoch) timestamp is still starred
    expect(isStarredAt(null)).toBe(false);
    expect(isStarredAt(undefined)).toBe(false);
  });
});

describe("partitionRailWorkspaces (#task:1888 — ownership split only; containers have no star, #task:1900)", () => {
  const ws = (id: string, over: { agentOwned?: boolean; archived?: boolean } = {}) => ({
    id,
    owner_agent_id: over.agentOwned ? `agent-of-${id}` : null,
    archived: over.archived,
  });

  it("splits workspaces by ownership and keeps input order within a group", () => {
    const { agentSpaces, regular } = partitionRailWorkspaces([
      ws("r1"),
      ws("d1", { agentOwned: true }),
      ws("r2"),
      ws("d2", { agentOwned: true }),
    ]);
    expect(regular.map((w) => w.id)).toEqual(["r1", "r2"]);
    expect(agentSpaces.map((w) => w.id)).toEqual(["d1", "d2"]);
  });

  it("DROPS archived workspaces entirely (#task:1889 — no ARCHIVED group in the tree)", () => {
    const { regular, agentSpaces } = partitionRailWorkspaces([
      ws("a1", { archived: true }),
      ws("a2", { archived: true }),
      ws("ad", { agentOwned: true, archived: true }),
      ws("r1"),
    ]);
    expect(regular.map((w) => w.id)).toEqual(["r1"]);
    expect(agentSpaces).toEqual([]);
  });

  // The scope set for STARRED's freshness subscription (#task:1889). The bug this
  // pins is a WIRING bug, not a decision bug: `useFavorites` used to derive its
  // watched workspaces from the favorites rows it was currently showing, so a
  // parent whose last favorite got hidden dropped out of the set and the restore
  // event had nobody listening. Returning the scope from THIS call — the one place
  // that sees the raw input — is what makes "derived from the projection" not
  // expressible; these cells pin that it is strictly WIDER than the home groups.
  it("returns every raw workspace as the watch scope, including ones the tree drops", () => {
    const { agentSpaces, regular, allVisibleIds } = partitionRailWorkspaces([
      ws("r1"),
      ws("a1", { archived: true }),
      ws("d1", { agentOwned: true }),
    ]);
    // `a1` is archived: not in the tree, still watched — a restore is exactly the
    // event that brings its hidden star back.
    expect(allVisibleIds).toEqual(["r1", "a1", "d1"]);
    expect([...regular, ...agentSpaces].map((w) => w.id)).not.toContain("a1");
  });

  it("watches a workspace that contributes NO row at all (zero favorites, zero children)", () => {
    // An empty workspace holds no favorite, so a result-derived scope set excluded
    // it. It must still be watched: that is where a star waits to be restored.
    const { allVisibleIds } = partitionRailWorkspaces([ws("empty")]);
    expect(allVisibleIds).toEqual(["empty"]);
  });
});

it("projects only joined, active workspace-placed private chats from the given Agent home", () => {
  const chat = {
    id: "first",
    workspace_id: "agent-home",
    placement_kind: "workspace" as const,
    roster_policy: "fixed" as const,
    visibility: "private" as const,
    archived_at: null,
    is_member: true,
  };
  const later = { ...chat, id: "second" };
  expect(
    agentHomePrivateChannels("agent-home", [
      chat,
      { ...chat, id: "other", workspace_id: "another-home" },
      { ...chat, id: "not-joined", is_member: false },
      { ...chat, id: "unknown-membership", is_member: undefined },
      { ...chat, id: "archived", archived_at: 123 },
      { ...chat, id: "public", visibility: "public" },
      { ...chat, id: "group", roster_policy: "open" },
      { ...chat, id: "direct", placement_kind: "direct_pair" },
      later,
    ]),
  ).toEqual([chat, later]);
});
