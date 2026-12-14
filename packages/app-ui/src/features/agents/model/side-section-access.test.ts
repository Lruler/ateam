import { describe, expect, it } from "vitest";
import {
  normalizeAgentSideSection,
  resolveAgentSideSection,
  visibleAgentSideSections,
} from "./side-section-access";

describe("agent side section access", () => {
  it.each([
    [false, false, ["activity", "profile"]],
    [true, false, ["activity", "profile", "settings"]],
    [false, true, ["activity", "profile", "schedules"]],
    [true, true, ["activity", "profile", "schedules", "settings"]],
  ] as const)("projects file=%s schedule=%s access independently", (files, schedules, expected) => {
    expect(visibleAgentSideSections(files, schedules)).toEqual(expected);
  });

  it("clamps stored or externally requested private sections while permission is absent", () => {
    const visible = visibleAgentSideSections(false, false);

    expect(resolveAgentSideSection("settings", visible)).toBe("activity");
    expect(resolveAgentSideSection("schedules", visible)).toBe("activity");
    expect(resolveAgentSideSection("profile", visible)).toBe("profile");
  });

  it("restores legacy settings selections at the merged entry", () => {
    expect(normalizeAgentSideSection("workspace")).toBe("settings");
    expect(normalizeAgentSideSection("mcp")).toBe("settings");
    expect(normalizeAgentSideSection("chats")).toBe("activity");
  });

  it("uses the same selection safely across permission loss and resolution", () => {
    expect(resolveAgentSideSection("settings", visibleAgentSideSections(true, false))).toBe(
      "settings",
    );
    expect(resolveAgentSideSection("settings", visibleAgentSideSections(false, false))).toBe(
      "activity",
    );
    expect(resolveAgentSideSection("schedules", visibleAgentSideSections(false, true))).toBe(
      "schedules",
    );
  });
});
