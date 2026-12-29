import { describe, it, expect } from "vitest";
import { measuredTurns, summarizeTurns } from "./token-usage";

describe("model turn accounting", () => {
  it("keeps historical and invalid readings unknown and deduplicates activity ids", () => {
    const event = {
      id: 1,
      conversation_id: "c",
      agent_id: "a",
      kind: "turn_end" as const,
      created_at: 1,
      payload: {
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cached_input_tokens: 60,
          reasoning_tokens: 10,
          source: "codex",
        },
      },
    };
    const turns = measuredTurns([
      event,
      event,
      {
        ...event,
        id: 2,
        agent_id: "b",
        payload: {
          usage: { source: "claude", input_tokens: 50, output_tokens: 10, cache_write_tokens: 12 },
        },
      },
      { ...event, id: 3, payload: null },
      { ...event, id: 4, payload: { usage: { ...event.payload.usage, cached_input_tokens: 101 } } },
      { ...event, id: 5, kind: "text" },
    ]);
    expect(turns.map((t) => t.id)).toEqual([4, 3, 2, 1]);
    expect(summarizeTurns(turns)).toEqual({
      input: 150,
      output: 30,
      total: 180,
      measured: 2,
      turns: 4,
    });
  });
});
