import { describe, it, expect } from "vitest";
import { formatReferenceToken } from "@ateam/shared";
import {
  abilityKey,
  containsSelection,
  filterAbilities,
  rememberAbilities,
  recentAbilities,
  capabilityAgents,
  encodeAbilities,
  skillNames,
  mcpNames,
  toggleAbility,
  type AbilityDraft,
} from "./composer-abilities";
import {
  readComposerDraft,
  patchComposerAbilities,
  patchComposerDraftText,
  clearComposerDraft,
} from "../composer-draft-cache";

const a = {
  id: "a",
  runtime: "codex" as const,
  name: "alice",
  created_by_user_id: "me",
  materialization_status: "active" as const,
};
const b = { ...a, id: "b", name: "bob" };
const other = { ...a, id: "not-mine", created_by_user_id: "somebody" };
const skill = { kind: "skill", source: "profile", name: "ui-delivery" } as const;
const service = { kind: "mcp", source: "profile", name: "orders" } as const;
const one: AbilityDraft = { agentId: a.id, runtime: a.runtime, items: [skill] };
describe("conversation capability references", () => {
  it("does not leak other members or owned agents from elsewhere into a DM, thread or group", () => {
    const candidates = [
      a,
      b,
      other,
      { ...a, id: "pending", materialization_status: "failed" as const },
    ];
    expect(capabilityAgents(candidates, "me", new Set(["a", "not-mine", "pending"]))).toEqual([a]);
    expect(capabilityAgents(candidates, "me", new Set(["b"]))).toEqual([b]);
    expect(capabilityAgents(candidates, null, new Set(["a"]))).toEqual([]);
    expect(capabilityAgents(candidates, "me", new Set())).toEqual([]);
  });
  it("only exposes skill entrypoints and projects safe profile server names for this runtime", () => {
    expect(
      skillNames([
        { kind: "file", path: "skills/ui-delivery/SKILL.md" },
        { kind: "file", path: "skills/ui-delivery/other.md" },
        { kind: "directory", path: "skills/nested/SKILL.md" },
        { kind: "file", path: "skills/../SKILL.md" },
      ]),
    ).toEqual(["ui-delivery"]);
    const raw = JSON.stringify({
      mcpServers: { orders: { command: "private-runner", env: { TOKEN: "demo-secret" } } },
    });
    expect(mcpNames(raw, "codex")).toEqual(["orders"]);
    expect(mcpNames(raw, "pi")).toBeNull();
    expect(mcpNames("bad json", "codex")).toBeNull();
    expect(mcpNames(null, "codex")).toEqual([]);
  });
  it("allows combining both kinds while binding all references to one recipient", () => {
    const both = toggleAbility(one, a, service);
    expect(both?.items).toEqual([skill, service]);
    expect(toggleAbility(both, a, service)).toEqual(one);
    expect(toggleAbility(one, a, skill)).toBeUndefined();
    expect(toggleAbility(one, b, service)).toEqual({
      agentId: "b",
      runtime: b.runtime,
      items: [service],
    });
  });
  it("addresses group work once and never inserts profile configuration, foreign routes or credentials", () => {
    const selected = toggleAbility(one, a, service)!;
    const token = formatReferenceToken({ kind: "agent", handle: "alice" });
    const group = encodeAbilities("check", selected, a, "group");
    expect(group).toContain(token);
    expect(group).toContain("ui-delivery");
    expect(group).toContain("ateam_profile__orders");
    expect(group).not.toMatch(/demo-secret|TOKEN|private-runner/);
    expect(encodeAbilities(token + " hello", selected, a, "group").split(token)).toHaveLength(2);
    expect(encodeAbilities("DM", one, a, "direct")).not.toContain(token);
    expect(encodeAbilities("plain", undefined, undefined, "group")).toBe("plain");
    expect(() => encodeAbilities("wrong", one, b, "group")).toThrow();
  });
  it("separates capability-only drafts, preserves them through text edits and clears on send", () => {
    patchComposerAbilities("ability-cache", one);
    expect(readComposerDraft("ability-cache")?.abilities).toEqual(one);
    expect(readComposerDraft("ability-cache:thread")).toBeNull();
    patchComposerDraftText("ability-cache", "hello", 5);
    expect(readComposerDraft("ability-cache")?.abilities).toEqual(one);
    patchComposerAbilities("ability-cache", undefined);
    expect(readComposerDraft("ability-cache")?.text).toBe("hello");
    patchComposerAbilities("ability-cache", one);
    clearComposerDraft("ability-cache");
    expect(readComposerDraft("ability-cache")).toBeNull();
  });
});

it("keeps the DM owner addressed when the body already calls another agent", () => {
  const bob = formatReferenceToken({ kind: "agent", handle: b.name });
  const alice = formatReferenceToken({ kind: "agent", handle: a.name });
  const content = bob + " please compare";
  expect(encodeAbilities(content, one, a, "direct")).toContain(alice);
  expect(encodeAbilities(content, one, a, "direct")).toContain(bob);
  expect(encodeAbilities(content, one, a, "lead")).not.toContain(alice);
});

it("keeps homonymous MCP endpoints independent and addresses the actual server on all routes", () => {
  const native = { ...service, source: "runtime" } as const;
  const first = toggleAbility(undefined, a, native)!;
  const both = toggleAbility(first, a, service)!;
  expect(both.items).toHaveLength(2);
  expect(toggleAbility(both, a, service)).toEqual(first);
  expect(containsSelection([native, service], both, "codex")).toBe(true);
  expect(containsSelection([service], first, "codex")).toBe(false);
  expect(containsSelection([native], first, "claude")).toBe(false);
  for (const route of ["group", "direct", "lead"] as const) {
    expect(encodeAbilities("check", first, a, route)).toContain("MCP `orders`");
    expect(encodeAbilities("check", first, a, route)).not.toContain("ateam_profile");
    expect(encodeAbilities("check", both, a, route)).toContain("ateam_profile__orders");
    expect(() => encodeAbilities("check", first, { ...a, runtime: "claude" }, route)).toThrow();
  }
});
it("searches across types and surfaces recent tools only when the member and source still match", () => {
  const all = [service, skill];
  rememberAbilities(one, "me");
  expect(recentAbilities(a)).toEqual([abilityKey(skill)]);
  expect(recentAbilities(b)).toEqual([]);
  expect(filterAbilities(all, "all", "", recentAbilities(a), () => "Ateam")[0]).toEqual(skill);
  expect(filterAbilities([service], "all", "", recentAbilities(a), () => "Ateam")).toEqual([
    service,
  ]);
  expect(filterAbilities(all, "mcp", "OrDe", [], () => "Ateam")).toEqual([service]);
  expect(filterAbilities(all, "all", "ATEAM", [], () => "Ateam")).toHaveLength(2);
});
it("uses the native plugin address and a home-relative reference for a shared Claude skill", () => {
  const agent = { ...a, runtime: "claude" as const };
  const draft = toggleAbility(undefined, agent, {
    kind: "skill",
    source: "shared",
    name: "review",
  });
  const both = toggleAbility(draft, agent, {
    kind: "mcp",
    source: "plugin",
    name: "plugin:playwright:playwright",
  });
  const content = encodeAbilities("test", both, agent, "direct");
  expect(content).toContain("~/.agents/skills/review/SKILL.md");
  expect(content).toContain("MCP `plugin:playwright:playwright`");
  expect(content).not.toMatch(/ateam_profile|Users|token=/);
});

it("does not forward a selected service to a replacement computer", () => {
  const agent = { id: "a", name: "one", runtime: "codex" as const, host_id: "laptop" };
  const choice = { kind: "mcp", source: "runtime", name: "docs" } as const;
  const ref = toggleAbility(undefined, agent, choice)!;
  const moved = { ...agent, host_id: "other" };
  expect(() => encodeAbilities("read", ref, moved, "direct")).toThrow();
  expect(containsSelection([choice], ref, moved.runtime, moved.host_id)).toBe(false);
});
