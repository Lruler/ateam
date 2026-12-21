import { it, expect } from "vitest";
import { eventAgentLabel } from "./task-event-person";
it("labels an answer with the visible agent, including historical generated handles", () => {
  const handle = "agent-eb8194a1-5e11-4637-bd57-9283d68559b4";
  expect(eventAgentLabel(handle, "a", { name: handle, display_name: "大肥鱼（QA版）" })).toBe(
    "大肥鱼（QA版）",
  );
  expect(eventAgentLabel("Old", "a", { name: "qa" })).toBe("qa");
  expect(eventAgentLabel("Past", "a")).toBe("Past");
  expect(eventAgentLabel(handle, "a")).not.toContain(handle);
});
