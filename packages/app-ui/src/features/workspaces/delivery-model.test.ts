import { describe, it, expect } from "vitest";
import { traceGraph, intervals, compareReport, matchesCommit } from "./delivery-model";
describe("one delivery across handoffs", () => {
  it("does not attribute contemporaneous commits or a different task number", () => {
    const tasks = new Set(["Dcvd6zpc_M5CewRA"]);
    expect(matchesCommit({ tasks: ["other"] }, tasks)).toBe(false);
    expect(matchesCommit({ tasks: ["Dcvd6zpc_M5CewRA"] }, tasks)).toBe(true);
    const rows = traceGraph([
      { id: "M", parents: ["A", "B"] },
      { id: "B", parents: ["C"] },
      { id: "A", parents: ["C"] },
      { id: "C", parents: [] },
    ]);
    expect(rows[0]!.links.map((x) => x.to)).toEqual([0, 1]);
    expect(rows[1]!.lane).toBe(1);
    expect(rows[3]!.width).toBe(1);
  });
  it("does not equate dispatch or delivery with work, or extend an unknown end to now", () => {
    const spans = intervals([
      { kind: "task_create", at: 10, status: null },
      { kind: "delivered", at: 12, status: null },
      { kind: "task_claim", at: 20, status: null },
      { kind: "task_status", at: 35, status: "in_review" },
      { kind: "task_status", at: 70, status: "in_progress" },
    ]);
    expect(spans).toEqual([
      { from: 10, to: 20, kind: "queue" },
      { from: 20, to: 35, kind: "active" },
      { from: 35, to: 70, kind: "review" },
      { from: 70, to: null, kind: "active" },
    ]);
  });
  it("preserves unchanged report lines after an insertion", () => {
    expect(compareReport("a\nb", "a\nx\nb")).toEqual(["  a", "+ x", "  b"]);
  });
});
