import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentTurnUsage, readTeamTurns, TeamTurnUsage } from "./turn-usage";
import { summarizeTurns } from "../model/token-usage";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
const turn = {
  id: 5,
  kind: "turn_end" as const,
  created_at: 100,
  conversation_id: "conv",
  agent_id: "a",
  payload: {
    usage: { source: "codex", input_tokens: 75, output_tokens: 5, cached_input_tokens: 65 },
  },
};
describe("turn usage readout", () => {
  it("renders a native total, never converts a missing measurement to zero", () => {
    expect(renderToStaticMarkup(createElement(AgentTurnUsage, { events: [turn] }))).toContain("80");
    expect(
      renderToStaticMarkup(createElement(AgentTurnUsage, { events: [{ ...turn, payload: null }] })),
    ).toContain(t("agents.usageMissing"));
    expect(
      renderToStaticMarkup(createElement(TeamTurnUsage, { channelId: "conv", members: [] })),
    ).toBe("");
  });
  it("requests only retained turns of current members, paginates and handles missing usage", async () => {
    const mock = vi.mocked(api);
    mock
      .mockResolvedValueOnce({ events: [turn], next_before_id: 5 })
      .mockResolvedValueOnce({ events: [{ ...turn, id: 1, payload: null }], next_before_id: null })
      .mockResolvedValueOnce({ events: [{ ...turn, id: 7, agent_id: "b" }], next_before_id: null });
    const signal = new AbortController().signal;
    const turns = await readTeamTurns("conv", ["a", "b"], signal);
    expect(summarizeTurns(turns)).toMatchObject({ measured: 2, turns: 3, total: 160 });
    expect(mock.mock.calls.map(([url]) => url)).toEqual([
      "/api/conversations/conv/agents/a/activity?turns_only=true&limit=200",
      "/api/conversations/conv/agents/a/activity?turns_only=true&limit=200&before_id=5",
      "/api/conversations/conv/agents/b/activity?turns_only=true&limit=200",
    ]);
  });
  it("fails closed for a mis-scoped result", async () => {
    vi.mocked(api).mockResolvedValueOnce({ events: [turn], next_before_id: null });
    await expect(readTeamTurns("other", ["a"], new AbortController().signal)).rejects.toThrow();
  });
});
