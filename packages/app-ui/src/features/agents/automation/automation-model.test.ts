import { describe, it, expect } from "vitest";
import { buildCommand, chooseActors, ruleState, contextForTask } from "./automation-model";
const alice = { id: "build", created_by_user_id: "u" },
  qa = { id: "qa", created_by_user_id: "u" },
  other = { id: "x", created_by_user_id: "other" };
const draft = {
  cadence: 0,
  source: "build",
  task_number: 12,
  conversation: "a",
  key: "this-is-the-key",
  quota: 3,
  instruction: "  Check  ",
  title: "  QA  ",
};
describe("project automations", () => {
  it("resolves only members of this conversation and never picks another user's executor", () => {
    expect(chooseActors([alice, qa, other], "u", "build", null)).toEqual({
      executor: "qa",
      source: "build",
    });
    expect(chooseActors([alice, other], "u", "build", null).executor).toBeNull();
    expect(chooseActors([other, qa], "u", "x", "build").executor).toBeNull();
  });
  it("honors the library owner when starting a template and cannot silently substitute one", () => {
    expect(chooseActors([alice, qa], "u", null, "qa")).toEqual({ executor: "qa", source: "build" });
    expect(chooseActors([alice, other], "u", null, "qa").executor).toBeNull();
    expect(contextForTask(new URLSearchParams("fromTask=t"))).toBe("invalid");
  });
  it("never widens an invalid task or a missing group to all deliveries", () => {
    expect(contextForTask(new URLSearchParams("example=bad&source=a&channel=g"))).toBe("invalid");
    expect(contextForTask(new URLSearchParams("example=24&source=a"))).toBe("invalid");
    expect(contextForTask(new URLSearchParams("example=24&source=a&channel=g"))).toEqual({
      number: 24,
      source: "a",
      channel: "g",
    });
  });
  it("the preview and activation are the same immutable request apart from preview", () => {
    const command = buildCommand(draft, true);
    expect(command).toMatchObject({
      title: "QA",
      instruction: "Check",
      task_number: 12,
      source: "build",
    });
    expect({ ...command, preview: false }).toEqual(buildCommand(draft, false));
    expect(buildCommand({ ...draft, cadence: 3600 }, true)).toMatchObject({
      source: null,
      task_number: null,
    });
  });
  it("keeps queued final runs controllable, and separates a stopped timer from a paused rule", () => {
    expect(
      ruleState({ paused: false, quota: 2, consumed: 2, outcome: "pending", cadence: 0 }),
    ).toBe("active");
    expect(
      ruleState({ paused: true, quota: 2, consumed: 1, outcome: "cancelled", cadence: 0 }),
    ).toBe("paused");
    expect(
      ruleState({ paused: false, quota: 2, consumed: 1, outcome: "cancelled", cadence: 3600 }),
    ).toBe("ended");
    expect(ruleState({ paused: false, quota: 2, consumed: 2, outcome: "done", cadence: 0 })).toBe(
      "ended",
    );
  });
});
