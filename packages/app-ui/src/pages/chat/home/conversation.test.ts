import { describe, expect, it, vi } from "vitest";
import { HomeConversation, type Target, full } from "./conversation";

const qa: Target = { agentId: "qa", name: "QA", runtime: "claude", model: "one" };
const dev: Target = { ...qa, agentId: "dev", name: "Dev" };

describe("temporary home session", () => {
  it("retains a draft across views, locks the agent on first send and only forwards this chat", async () => {
    const ask = vi.fn(async () => ({ text: "answer" }));
    const chat = new HomeConversation(ask, null);
    const off = chat.subscribe(() => {});
    chat.edit("ask");
    chat.select("qa");
    off();
    expect(chat.snapshot().draft).toBe("ask");
    await chat.send(qa);
    chat.select("dev");
    chat.edit("follow up");
    await chat.send(dev);
    await chat.send({ ...qa, model: "another" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(chat.snapshot().selectedId).toBe("qa");
    await chat.send(qa);
    expect(ask).toHaveBeenLastCalledWith({
      agentId: "qa",
      runtime: "claude",
      model: "one",
      messages: [
        { role: "user", content: "ask" },
        { role: "assistant", content: "answer" },
        { role: "user", content: "follow up" },
      ],
    });
    chat.end();
    chat.select("dev");
    chat.edit("fresh");
    await chat.send(dev);
    expect(ask).toHaveBeenLastCalledWith({
      agentId: "dev",
      runtime: "claude",
      model: "one",
      messages: [{ role: "user", content: "fresh" }],
    });
  });
  it("clears a pending answer and ignores it after a new question to the same agent", async () => {
    let release!: (reply: { text: string }) => void;
    const first = new Promise<{ text: string }>((resolve) => {
      release = resolve;
    });
    const ask = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce({ text: "new" });
    const chat = new HomeConversation(ask, "qa");
    chat.edit("first");
    const task = chat.send(qa);
    await chat.send(dev);
    expect(ask).toHaveBeenCalledTimes(1);
    chat.end();
    expect(chat.snapshot()).toMatchObject({ target: null, draft: "", turns: [], pending: null });
    chat.edit("second");
    await chat.send(qa);
    release({ text: "late" });
    await task;
    expect(chat.snapshot().turns.map((t) => t.content)).toEqual(["second", "new"]);
  });
  it("preserves a failed draft for retry without sharing it across accounts", async () => {
    const ask = vi
      .fn()
      .mockRejectedValueOnce(new Error("ipc"))
      .mockResolvedValueOnce({ error: "role" });
    const chat = new HomeConversation(ask, null);
    chat.edit("question");
    await chat.send(qa);
    expect(chat.snapshot()).toMatchObject({ error: "request", draft: "question", turns: [] });
    await chat.send(qa);
    expect(chat.snapshot()).toMatchObject({ error: "role", draft: "question", turns: [] });
    expect(new HomeConversation(ask, null).snapshot()).toMatchObject({
      draft: "",
      selectedId: null,
      turns: [],
    });
  });
  it("guards the history budget before sending", async () => {
    const ask = vi.fn(async () => ({ text: "ok" }));
    const chat = new HomeConversation(ask, null);
    chat.edit("a".repeat(64001));
    await chat.send(qa);
    expect(ask).not.toHaveBeenCalled();
    for (let n = 0; n < 17; n++) {
      chat.edit("hi");
      await chat.send(qa);
    }
    expect(ask).toHaveBeenCalledTimes(16);
    expect(full(chat.snapshot())).toBe(true);
  });
});

describe("new task isolation", () => {
  const skill = {
    agentId: "qa",
    runtime: qa.runtime,
    items: [{ kind: "skill", source: "profile", name: "review" }],
  } as const;
  it("keeps history with the Lead, shares only this question with selected participants and resets one-shot options", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ text: "old answer" })
      .mockResolvedValueOnce({ text: '["verify"]' })
      .mockResolvedValueOnce({ text: "found" })
      .mockResolvedValueOnce({ text: "combined" })
      .mockResolvedValueOnce({ text: "done" });
    const chat = new HomeConversation(ask, null);
    chat.edit("private earlier text");
    await chat.send(qa);
    chat.configure({ peers: [dev], skills: skill });
    chat.edit("new question");
    await chat.send(qa);
    expect(ask.mock.calls.map(([r]) => r.agentId)).toEqual(["qa", "qa", "dev", "qa"]);
    for (const [req] of ask.mock.calls.slice(1, 3)) {
      expect(req.messages).toHaveLength(1);
      expect(JSON.stringify(req)).not.toContain("private earlier");
      expect(req.skills).toBeUndefined();
      expect(JSON.stringify(req)).not.toContain('"review"');
    }
    expect(ask.mock.calls[1]![0].messages[0].content).toContain("Reserve skill-specific work");
    expect(ask.mock.calls[2]![0].messages[0].content).toContain("verify");
    expect(ask.mock.calls[2]![0].messages[0].content).toContain("Only the Lead");
    expect(ask.mock.calls[3]![0].messages[2].content).toContain("found");
    expect(ask.mock.calls[3]![0].messages[2].content).toContain("Members did not receive");
    expect(ask.mock.calls[3]![0].skills).toEqual(skill.items);
    expect(chat.snapshot().traces[1]?.steps?.[0]?.result).toBe("found");
    expect(chat.snapshot().options).toEqual({ files: [] });
    chat.edit("more");
    await chat.send(qa);
    expect(ask.mock.calls[4]![0].messages).toHaveLength(5);
    expect(ask.mock.calls[4]![0].skills).toBeUndefined();
    chat.end();
    expect(chat.snapshot()).toMatchObject({ turns: [], traces: [], options: { files: [] } });
  });
  it("does not claim a skill was selected for plain Lead collaboration", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ text: '["check the date"]' })
      .mockResolvedValueOnce({ text: "valid" })
      .mockResolvedValueOnce({ text: "confirmed" });
    const chat = new HomeConversation(ask, "qa");
    chat.configure({ peers: [dev] });
    chat.edit("Check Feb 29");
    await chat.send(qa);
    expect(chat.snapshot().turns.at(-1)?.content).toBe("confirmed");
    expect(JSON.stringify(ask.mock.calls)).not.toMatch(/skill/i);
  });
  it("never lets a model choose other recipients or start work after the session ends", async () => {
    let release!: (r: { text: string }) => void;
    const wait = new Promise<{ text: string }>((done) => {
      release = done;
    });
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ text: '[{"agentId":"other"}]' })
      .mockReturnValueOnce(wait);
    const chat = new HomeConversation(ask, "qa");
    chat.configure({ peers: [dev] });
    chat.edit("hello");
    await chat.send(qa);
    expect(chat.snapshot()).toMatchObject({ error: "plan", draft: "hello", turns: [] });
    const result = chat.send(qa);
    chat.end();
    release({ text: '["run"]' });
    await result;
    expect(ask).toHaveBeenCalledTimes(2);
    expect(chat.snapshot().turns).toEqual([]);
  });
  it("removes stale choices on switch and does not upload attachments to an existing conversation", async () => {
    const ask = vi.fn().mockResolvedValue({ text: "ok" });
    const chat = new HomeConversation(ask, "qa");
    chat.configure({ skills: skill, peers: [dev] });
    chat.addFiles([new File(["note"], "note.md")]);
    chat.select(dev.agentId);
    expect(chat.snapshot().options).toEqual({ files: [expect.any(File)] });
    chat.edit("read");
    await chat.send(dev);
    expect(ask.mock.calls[0]![0].messages[0].content).toContain("note.md");
    expect(chat.snapshot().traces[0]).toMatchObject({ prompt: "read", files: ["note.md"] });
    chat.addFiles([new File(["executable"], "bad.exe")]);
    expect(chat.snapshot()).toMatchObject({ error: "file", options: { files: [] } });
  });
});

describe("temporary execution", () => {
  const draft = {
    agentId: "qa",
    runtime: qa.runtime,
    items: [{ kind: "mcp", name: "calendar", source: "profile" }],
  } as const;
  it("formats a noisy long summary without replaying actions or sharing earlier turns", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ text: '["inspect"]' })
      .mockResolvedValueOnce({ text: "2000 is valid" })
      .mockResolvedValueOnce({ text: "失败分配：无。分歧：2000年是闰年。" })
      .mockResolvedValueOnce({ text: "2000年通过" });
    const chat = new HomeConversation(ask, "qa");
    chat.configure({ peers: [dev], skills: draft });
    chat.edit("核对日期，限10字");
    await chat.send(qa);
    expect(chat.snapshot().turns[1]?.content).toBe("2000年通过");
    expect(ask.mock.calls[2]![0].skills).toEqual(draft.items);
    expect(ask.mock.calls[2]![0].messages[0].content).toContain("10 characters");
    expect(ask.mock.calls.filter(([r]) => r.skills)).toHaveLength(1);
    expect(ask.mock.calls[3]![0].messages).toHaveLength(1);
  });
  it("repairs a missing requested receipt with this turn's evidence and no executable tools", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ text: '["check date"]' })
      .mockResolvedValueOnce({ text: "valid" })
      .mockImplementationOnce(async () => {
        chat.receive({ id: "r", kind: "mcp", name: "calendar", state: "done", detail: "OK-9138" });
        return { text: "日期有效" };
      })
      .mockResolvedValueOnce({ text: "日期有效 OK-9138" });
    const chat = new HomeConversation(ask, "qa");
    chat.configure({ peers: [dev], skills: draft });
    chat.addFiles([new File(["private attachment"], "a.txt", { type: "text/plain" })]);
    chat.edit("判断日期并附完整回执。限120字。");
    await chat.send(qa);
    expect(chat.snapshot().turns[1]?.content).toBe("日期有效 OK-9138");
    const edit = ask.mock.calls[3]![0];
    expect(edit.skills).toBeUndefined();
    expect(edit.messages[0].content).toContain("判断日期并附完整回执");
    expect(edit.messages[0].content).toContain("OK-9138");
    expect(edit.messages[0].content).not.toContain("private attachment");
    expect(ask.mock.calls.filter(([r]) => r.skills)).toHaveLength(1);
    expect(JSON.stringify(ask.mock.calls.slice(0, 2))).not.toContain("OK-9138");
  });
  it("keeps evidence on a lost final reply and removes it when ended", async () => {
    const controls = { decide: vi.fn(), cancel: vi.fn(), subscribe: vi.fn() };
    const chat = new HomeConversation(
      async () => {
        chat.receive({ id: "1", kind: "script", name: "run.py", state: "approval", detail: "{}" });
        chat.decide("unknown", true);
        chat.decide("1", true);
        chat.receive({
          id: "1",
          kind: "script",
          name: "run.py",
          state: "done",
          detail: "test-only-value",
        });
        return { error: "timeout" };
      },
      "qa",
      controls,
    );
    chat.edit("go");
    await chat.send(qa);
    expect(controls.decide).toHaveBeenCalledExactlyOnceWith("1", true);
    expect(chat.snapshot().traces[0]?.actions).toHaveLength(1);
    expect(chat.snapshot().draft).toBe("");
    expect(chat.snapshot().turns).toHaveLength(2);
    chat.end();
    expect(JSON.stringify(chat.snapshot())).not.toContain("test-only-value");
  });
  it("cancels the pending approval and ignores late replies on clear", async () => {
    const controls = { decide: vi.fn(), cancel: vi.fn(), subscribe: vi.fn() };
    const chat = new HomeConversation(async () => ({ text: "late" }), null, controls);
    chat.edit("go");
    const work = chat.send(qa);
    chat.receive({ id: "3", kind: "mcp", name: "verify", state: "approval", detail: "{}" });
    chat.end();
    chat.decide("3", true);
    await work;
    expect(controls.cancel).toHaveBeenCalledOnce();
    expect(controls.decide).not.toHaveBeenCalled();
    expect(chat.snapshot().turns).toEqual([]);
  });
});

it("keeps tool evidence for the lead's own follow-up only until the session ends", async () => {
  const ask = vi
    .fn()
    .mockImplementationOnce(async () => {
      chat.receive({ id: "a", kind: "script", name: "read", state: "done", detail: "receipt-47" });
      return { text: "done" };
    })
    .mockResolvedValueOnce({ text: '["check"]' })
    .mockResolvedValueOnce({ text: "ok" })
    .mockResolvedValueOnce({ text: "receipt-47" })
    .mockResolvedValueOnce({ text: "empty" });
  const chat = new HomeConversation(ask, null);
  chat.edit("run");
  await chat.send(qa);
  chat.configure({ peers: [dev] });
  chat.edit("what was the receipt?");
  await chat.send(qa);
  expect(JSON.stringify(ask.mock.calls.slice(1, 3))).not.toContain("receipt-47");
  expect(JSON.stringify(ask.mock.calls[3])).toContain("receipt-47");
  chat.end();
  chat.edit("check");
  await chat.send(qa);
  expect(JSON.stringify(ask.mock.calls[4])).not.toContain("receipt-47");
});
