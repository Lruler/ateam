import { describe, expect, it, vi } from "vitest";
import {
  NAV_SECTION_SHORTCUTS,
  dispatchNavSection,
  resolveContextualClose,
  type ContextualCloseState,
  type NavSectionApi,
} from "./keyboard-shortcuts";

/**
 * Behavior-level tests for the two keyboard-shortcut cores: the
 * ⌘1–5 nav mapping and the ⌘W ladder resolver. Both are pure by design, so the
 * contract that matters — WHICH section a digit selects, and WHICH layer ⌘W
 * peels — is locked here without a DOM/keyboard harness. Per standing rule this
 * guards SEMANTICS (mapping + ladder order), not sizes or key-event plumbing.
 */

describe("NAV_SECTION_SHORTCUTS — ⌘1–5 → nav-rail section", () => {
  it("binds digits 1–5 to the five primary sections in rail order", () => {
    expect(NAV_SECTION_SHORTCUTS.map((s) => [s.digit, s.section])).toEqual([
      [1, "chat"],
      [2, "activity"],
      [3, "tasks"],
      [4, "members"],
      [5, "computers"],
    ]);
  });

  it("keys on the physical Digit<n> code so the binding is layout-stable", () => {
    for (const s of NAV_SECTION_SHORTCUTS) {
      expect(s.code).toBe(`Digit${s.digit}`);
    }
  });

  it("never binds settings (bottom utility, no digit)", () => {
    expect(NAV_SECTION_SHORTCUTS.some((s) => (s.section as string) === "settings")).toBe(false);
  });
});

describe("dispatchNavSection — routes a section to its nav call", () => {
  function makeNav(): NavSectionApi & Record<string, ReturnType<typeof vi.fn>> {
    return {
      toChat: vi.fn(),
      toActivity: vi.fn(),
      toTasks: vi.fn(),
      toMembers: vi.fn(),
      toComputers: vi.fn(),
    };
  }

  it.each([
    ["chat", "toChat"],
    ["activity", "toActivity"],
    ["tasks", "toTasks"],
    ["members", "toMembers"],
    ["computers", "toComputers"],
  ] as const)("%s → nav.%s()", (section, method) => {
    const nav = makeNav();
    dispatchNavSection(nav, section);
    expect(nav[method]).toHaveBeenCalledTimes(1);
    // no other nav call fired
    for (const [key, fn] of Object.entries(nav)) {
      if (key !== method) expect(fn).not.toHaveBeenCalled();
    }
  });
});

describe("resolveContextualClose — the ⌘W ladder", () => {
  const NOTHING_OPEN: ContextualCloseState = {
    agentPanelId: null,
    taskPaneOpen: false,
    sideConversationId: null,
    threadRootId: null,
    activityChannelOpen: false,
  };

  it("the agent panel closes before the underlying pane", () => {
    expect(
      resolveContextualClose({
        ...NOTHING_OPEN,
        agentPanelId: "a1",
        taskPaneOpen: true,
        threadRootId: "root1",
        activityChannelOpen: true,
      }),
    ).toEqual({ outcome: "closed-panel", target: "agent" });
  });

  it("the task pane peels above the thread it covers", () => {
    // task preserves the covered thread as the restore destination, so
    // ⌘W peels the task pane before the conversation pane beneath it.
    expect(
      resolveContextualClose({
        ...NOTHING_OPEN,
        taskPaneOpen: true,
        threadRootId: "root1",
      }),
    ).toEqual({ outcome: "closed-panel", target: "task" });
  });

  it("a side conversation takes precedence over a thread", () => {
    expect(
      resolveContextualClose({
        ...NOTHING_OPEN,
        sideConversationId: "c1",
        threadRootId: "root1",
      }),
    ).toEqual({ outcome: "closed-panel", target: "side" });
    expect(
      resolveContextualClose({
        ...NOTHING_OPEN,
        threadRootId: "root1",
      }),
    ).toEqual({ outcome: "closed-panel", target: "thread" });
  });

  it("the Activity channel detail closes after its thread", () => {
    // thread sits above the activity channel → peel the thread first
    expect(
      resolveContextualClose({
        ...NOTHING_OPEN,
        activityChannelOpen: true,
        threadRootId: "root1",
      }),
    ).toEqual({ outcome: "closed-panel", target: "thread" });
    // nothing above it → pop back to the Activity list
    expect(resolveContextualClose({ ...NOTHING_OPEN, activityChannelOpen: true })).toEqual({
      outcome: "closed-panel",
      target: "activity-channel",
    });
  });

  it("backgrounds the app when no surface can close", () => {
    // Also covers the Chat main channel: it never sets activityChannelOpen, so
    // when only it remains ⌘W falls through to backgrounding, not a close.
    expect(resolveContextualClose(NOTHING_OPEN)).toEqual({
      outcome: "background-app",
      target: null,
    });
  });
});

it("closes a human inspector before its preserved thread", () => {
  expect(
    resolveContextualClose({
      agentPanelId: null,
      humanPanelId: "user-b",
      taskPaneOpen: false,
      sideConversationId: null,
      threadRootId: "root",
      activityChannelOpen: false,
    }),
  ).toEqual({ outcome: "closed-panel", target: "human" });
});

it("closes channel settings before the preserved thread", () => {
  expect(
    resolveContextualClose({
      agentPanelId: null,
      humanPanelId: null,
      channelSettingsId: "channel-a",
      taskPaneOpen: false,
      sideConversationId: null,
      threadRootId: "root",
      activityChannelOpen: false,
    }),
  ).toEqual({ outcome: "closed-panel", target: "settings" });
});
