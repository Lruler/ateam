import { describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { mergeChatTurns, readChatTurns, selectedTurn } from "./chat-turns";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
const receipt = {
  anchor: 32,
  agent_id: "lead",
  shared: true,
  name: "Lead",
  at: 123,
  complete: true,
  usage: null,
  receipts: [28],
  replies: ["a"],
};
const page = { conversation_id: "room", next_before_id: 30, turns: [receipt] };

describe("chat turn index", () => {
  it("merges overlapping receipts by terminal id and refuses to guess an older reply", () => {
    const pending = {
      ...receipt,
      anchor: 41,
      receipts: [36],
      agent_id: "worker",
      shared: false,
      complete: false,
      replies: [],
    };
    const list = mergeChatTurns([
      page,
      { ...page, turns: [pending, { ...receipt, replies: ["b", "a"] }] },
    ]);
    expect(list).toHaveLength(2);
    expect(selectedTurn(list, "latest")).toMatchObject({
      id: 41,
      pending: true,
      conversationId: "room",
    });
    expect(selectedTurn(list, 36)?.id).toBe(41);
    const closed = mergeChatTurns([
      { ...page, turns: [{ ...pending, complete: true, anchor: 45 }] },
    ]);
    expect(selectedTurn(closed, 36)).toMatchObject({ id: 45, pending: false });
    expect(selectedTurn(list, 32)).toMatchObject({
      replies: ["a", "b"],
      conversationId: undefined,
    });
    expect(selectedTurn(list, { reply: "b", agent: "lead" })?.id).toBe(32);
    expect(selectedTurn(list, { reply: "a", agent: "worker" })).toBeUndefined();
    expect(selectedTurn(list, { reply: "missing", agent: "lead" })).toBeUndefined();
    expect(receipt.replies).toEqual(["a"]);
  });
  it("uses a scoped, cancellable reply query and rejects a foreign room or non-advancing cursor", async () => {
    const signal = new AbortController().signal;
    const mock = vi.mocked(api).mockResolvedValue(page);
    expect(await readChatTurns("room", signal, undefined, "a/b &")).toEqual(page);
    expect(mock).toHaveBeenCalledWith("/api/conversations/room/turns?reply=a%2Fb+%26", { signal });
    await expect(readChatTurns("other", signal)).rejects.toThrow();
    await expect(readChatTurns("room", signal, 30)).rejects.toThrow();
  });
});
