import { describe, expect, it, vi } from "vitest";
import { apiPaths } from "@ateam/shared";
import { answerTemporaryChat } from "../temporary-chat.js";

const agent = {
  id: "a",
  name: "agent",
  display_name: "Iris",
  runtime: "claude" as const,
  model: "local[1m]",
  reasoning_effort: null,
  fast_mode: null,
  host_id: "h",
  host_label: null,
  description: "QA",
  session_scope: "agent",
  created_by_user_id: "u",
  avatar_url: null,
  materialization_status: "active",
  materialization_failed_at: null,
  materialization_failed_code: null,
  deletion_started_at: null,
  created_at: 1,
  updated_at: 2,
};
const input = {
  agentId: "a",
  model: "local",
  runtime: agent.runtime,
  messages: [{ role: "user" as const, content: "question" }],
};
function setup() {
  const file = {
    path: "system_prompt.md",
    content: "Check the limits",
    size: 16,
    mtime: 1,
    truncated: false,
  };
  const read = vi
    .fn()
    .mockResolvedValueOnce({ view: "privileged", agent })
    .mockResolvedValueOnce({ runtime: "claude", models: ["local"], detected_at: 1 })
    .mockResolvedValueOnce({ file });
  const ask = vi.fn(async () => "reply");
  const context = { read, ask, viewer: "u", host: "h", valid: () => true };
  return { context, read, ask, file };
}
describe("desktop temporary request", () => {
  it("only resolves the caller's agent, model catalog and fixed L1 role, without a direct pair", async () => {
    const { context, read, ask } = setup();
    expect(
      await answerTemporaryChat({ ...input, ...{ role: "forged", conversationId: "dm" } }, context),
    ).toEqual({ text: "reply" });
    expect(read.mock.calls).toEqual([
      [apiPaths.agent("a")],
      [apiPaths.hostRuntimeModels("h", "claude")],
      [apiPaths.agentWorkspaceFile("a") + "?path=system_prompt.md"],
    ]);
    expect(ask).toHaveBeenCalledWith(
      "local",
      { name: "Iris", description: "QA", role: "Check the limits" },
      input.messages,
      expect.anything(),
    );
  });
  it.each([{ viewer: "other" }, { host: "other" }, { valid: () => false }])(
    "requires local ownership and a current session",
    async (overrides) => {
      const { context, ask, read } = setup();
      expect(await answerTemporaryChat(input, { ...context, ...overrides })).toEqual({
        error: "unavailable",
      });
      expect(read.mock.calls.length).toBeLessThan(2);
      expect(ask).not.toHaveBeenCalled();
    },
  );
  it("blocks stale model or runtime choices and refuses a substituted profile path", async () => {
    for (const change of [
      { model: "other" },
      { runtime: "trae" as const },
      { agentId: "../other" },
    ]) {
      const { context, ask } = setup();
      expect(await answerTemporaryChat({ ...input, ...change }, context)).toEqual({
        error: "unavailable",
      });
      expect(ask).not.toHaveBeenCalled();
    }
    const { context, file, ask } = setup();
    file.path = "MEMORY.md";
    expect(await answerTemporaryChat(input, context)).toEqual({ error: "role" });
    expect(ask).not.toHaveBeenCalled();
  });
  it("does not silently omit a truncated role or return a reply after sign-out", async () => {
    const { context, file, ask } = setup();
    file.truncated = true;
    expect(await answerTemporaryChat(input, context)).toEqual({ error: "role" });
    expect(ask).not.toHaveBeenCalled();
    const next = setup();
    let current = true;
    next.context.valid = () => current;
    next.ask.mockImplementationOnce(async () => {
      current = false;
      return "stale";
    });
    expect(await answerTemporaryChat(input, next.context)).toEqual({ error: "unavailable" });
  });
});

describe("new task skill selection", () => {
  const skill = { kind: "skill", source: "profile", name: "demo" } as const;
  it("loads the selected role and one allowed skill from the owning Agent, without invoking a runtime", async () => {
    const { context, read, ask, file } = setup();
    read
      .mockResolvedValueOnce({ runtime: "claude", items: [skill], incomplete: false })
      .mockResolvedValueOnce({
        file: { ...file, path: "skills/demo/SKILL.md", content: "Provide examples" },
      });
    expect(await answerTemporaryChat({ ...input, skills: [skill] }, context)).toEqual({
      text: "reply",
    });
    expect(ask).toHaveBeenCalledWith(
      "local",
      expect.objectContaining({ skills: [{ name: "demo", text: "Provide examples" }] }),
      input.messages,
      expect.anything(),
    );
    expect(read.mock.calls.at(-1)?.[0]).toBe(
      apiPaths.agentWorkspaceFile("a") + "?path=skills%2Fdemo%2FSKILL.md",
    );
  });
  it("rejects stale, malicious, project and MCP entries even from a modified renderer", async () => {
    for (const item of [
      { ...skill, name: "unknown" },
      { ...skill, name: "../../notes" },
      { ...skill, kind: "mcp" as const },
      { ...skill, source: "project" as const },
    ]) {
      const { context, ask, read } = setup();
      read.mockResolvedValueOnce({ runtime: "claude", items: [skill], incomplete: false });
      expect(await answerTemporaryChat({ ...input, skills: [item] }, context)).toEqual({
        error: "skill",
      });
      expect(ask).not.toHaveBeenCalled();
    }
  });
});
