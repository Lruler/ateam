import { it, expect } from "vitest";
import { commission, decisionCount, availableActions } from "./bot-model";
const d = {
  key: "request-to-validate",
  title: " Brief ",
  instruction: " Verify ",
  conversation: "room",
  source: "previous",
  task_number: 3,
  quota: 5,
  cadence: -1,
};
it("commission starts with one execution and never carries a previous source into the timer", () => {
  expect(commission(d, "b", true)).toEqual({
    ...d,
    action: "commission",
    title: "Brief",
    instruction: "Verify",
    source: null,
    task_number: null,
    quota: 1,
    preview: true,
    reviewer: "b",
  });
  expect(commission({ ...d, cadence: 0 }, "b", false)).toMatchObject({
    source: "previous",
    task_number: 3,
    quota: 5,
    preview: false,
  });
});
it("counts human decisions separately from external waits and retries", () => {
  expect(decisionCount(["external", "decision", "recovery", "working", "review", "accepted"])).toBe(
    2,
  );
  expect(availableActions("accepted", false, false)).toEqual([]);
  expect(availableActions("review", false, false)).toContain("accept");
  expect(availableActions("review", true, false)).toContain("accept");
  expect(availableActions("external", false, false)).toContain("continue");
  expect(availableActions("working", false, true)).not.toContain("reassign");
});
