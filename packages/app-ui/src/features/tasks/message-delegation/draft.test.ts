import { describe, it, expect } from "vitest";
import { canDispatch, cleanTitle, draftLines } from "./draft";
describe("group dispatch", () => {
  it("only submits still-visible, unassigned group members after refreshing", () => {
    const draft = {
      existing: "already shipped",
      removed: "left group",
      active: " do  work ",
      empty: "   ",
    };
    expect(draftLines(draft, new Set(["active", "empty"]))).toEqual([
      { agent_id: "active", title: "do work" },
      { agent_id: "empty", title: "" },
    ]);
    expect(draft.active).toBe(" do  work ");
  });
  it("validates the whole assignment before sending, including the current group roster", () => {
    const members = new Set(["a", "b"]);
    const a = { agent_id: "a", title: "整理\n  部署步骤" },
      b = { agent_id: "b", title: "验收启动" };
    expect(cleanTitle(a.title)).toBe("整理 部署步骤");
    expect(canDispatch([a, b], members)).toBe(true);
    for (const lines of [
      [],
      [a, a],
      [a, { ...b, agent_id: "outsider" }],
      [a, { ...b, title: "  " }],
      [a, { ...b, title: "x".repeat(201) }],
    ])
      expect(canDispatch(lines, members)).toBe(false);
  });
});
