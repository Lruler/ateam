import { describe, it, expect } from "vitest";
import { canDispatch, cleanTitle, draftLines, dependencyIssue, dependencyPath } from "./draft";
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

it("accepts a forward reference and rejects missing, repeated, self or cyclic inputs", () => {
  const members = new Set(["a", "b", "c"]);
  const lines = [
    { agent_id: "a", title: "Merge", depends_on: ["b", "c"] },
    { agent_id: "b", title: "Review" },
    { agent_id: "c", title: "Verify" },
  ];
  expect(canDispatch(lines, members)).toBe(true);
  for (const depends_on of [["a"], ["b"], ["unknown"], ["c", "c"]]) {
    expect(
      canDispatch(
        lines.map((row) => (row.agent_id === "b" ? { ...row, depends_on } : row)),
        members,
      ),
    ).toBe(false);
  }
});

it("keeps repeated assignees distinct and prevents self review and ambiguous references", () => {
  const members = new Set(["a", "b"]);
  const work = { step_id: "start", agent_id: "a", title: "Build" };
  const check = {
    step_id: "test",
    agent_id: "b",
    title: "Test",
    depends_on: ["start"],
    independent_review: true,
  };
  const merge = {
    step_id: "merge",
    agent_id: "a",
    title: "Summarize",
    depends_on: ["start", "test"],
  };
  expect(canDispatch([merge, work, check], members)).toBe(true);
  for (const invalid of [
    [work, { ...check, agent_id: "a" }],
    [work, { ...check, step_id: "start" }],
    [work, { ...check, depends_on: ["a"] }],
    [work, { ...check, depends_on: [] }],
    [work, { ...check, step_id: undefined }],
    [work, check, { ...merge, step_id: "bad id" }],
    [{ ...work, depends_on: ["merge"] }, check, merge],
  ])
    expect(canDispatch(invalid, members)).toBe(false);
});

it("explains the blocking chain before the last dependency is selected and separates review conflicts", () => {
  const steps = [
    { step_id: "a", agent_id: "qa", title: "Build" },
    { step_id: "b", agent_id: "qa", title: "Test", depends_on: ["a"] },
    { step_id: "c", agent_id: "ops", title: "Deploy", depends_on: ["b"] },
  ];
  expect(dependencyPath(steps, "c", "a")).toEqual(["c", "b", "a"]);
  expect(dependencyPath(steps, "a", "c")).toBeNull();
  expect(dependencyIssue(steps)).toBeNull();
  expect(dependencyIssue([{ ...steps[0]!, depends_on: ["c"] }, ...steps.slice(1)])).toMatchObject({
    kind: "cycle",
    index: 0,
  });
  expect(dependencyIssue([steps[0]!, { ...steps[1]!, independent_review: true }])).toEqual({
    kind: "review",
    index: 1,
  });
});
