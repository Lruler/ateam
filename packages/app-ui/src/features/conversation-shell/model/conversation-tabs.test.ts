import { describe, expect, it } from "vitest";
import {
  addTab,
  isDefaultTabs,
  isRemovable,
  normalizeTabs,
  parseTab,
  parseTabs,
  removeTab,
  reorderTabs,
  resolveActiveTabKey,
  tabKey,
  type Tab,
} from "./conversation-tabs";

const chat: Tab = { kind: "chat" };
const attachment = (id: string): Tab => ({
  kind: "attachment",
  attachmentId: id,
  filename: `${id}.html`,
  contentType: "text/html",
});

describe("conversation tab order", () => {
  it("keys chat and attachments separately and only allows closing previews", () => {
    expect(tabKey(chat)).toBe("chat");
    expect(tabKey(attachment("chat"))).toBe("attachment:chat");
    expect(isRemovable(chat)).toBe(false);
    expect(isRemovable(attachment("a"))).toBe(true);
  });

  it("adds missing Chat while preserving the first occurrence of each tab", () => {
    expect(normalizeTabs([])).toEqual([chat]);
    expect(normalizeTabs([attachment("a"), attachment("a"), attachment("b")])).toEqual([
      attachment("a"),
      attachment("b"),
      chat,
    ]);
    expect(normalizeTabs([attachment("a"), chat, chat])).toEqual([attachment("a"), chat]);
  });

  it("appends an attachment once by id", () => {
    const tabs = addTab([chat], attachment("a"));
    expect(tabs).toEqual([chat, attachment("a")]);
    expect(addTab(tabs, attachment("a"))).toBe(tabs);
  });

  it("closes an attachment and ignores Chat and unknown ids", () => {
    const tabs = [chat, attachment("a")];
    expect(removeTab(tabs, "attachment:a")).toEqual([chat]);
    expect(removeTab(tabs, "chat")).toBe(tabs);
    expect(removeTab(tabs, "attachment:missing")).toBe(tabs);
  });

  it("can reorder Chat alongside previews and ignores invalid moves", () => {
    const tabs = [chat, attachment("a"), attachment("b")];
    expect(reorderTabs(tabs, 0, 2)).toEqual([attachment("a"), attachment("b"), chat]);
    expect(reorderTabs(tabs, -1, 2)).toBe(tabs);
    expect(reorderTabs(tabs, 0, 3)).toBe(tabs);
    expect(reorderTabs(tabs, 1, 1)).toBe(tabs);
  });

  it("keeps a valid active key and falls back to the leading tab when a preview closes", () => {
    const tabs = [attachment("a"), chat, attachment("b")];
    expect(resolveActiveTabKey(tabs, "attachment:b")).toBe("attachment:b");
    expect(resolveActiveTabKey(tabs, "chat")).toBe("chat");
    expect(resolveActiveTabKey(tabs, "attachment:gone")).toBe("attachment:a");
    expect(resolveActiveTabKey([], null)).toBe("chat");
  });

  it("recognizes Chat as the only default order", () => {
    expect(isDefaultTabs([chat])).toBe(true);
    expect(isDefaultTabs([chat, attachment("a")])).toBe(false);
    expect(isDefaultTabs([])).toBe(false);
  });
});

describe("persisted conversation tabs", () => {
  it("reads valid tabs and repairs corrupt or partial layouts", () => {
    expect(parseTab(chat)).toEqual(chat);
    expect(parseTab(attachment("a"))).toEqual(attachment("a"));
    expect(
      parseTab({ kind: "attachment", attachmentId: "", filename: "x", contentType: "text/html" }),
    ).toBeNull();
    expect(parseTab({ kind: "attachment", attachmentId: "a", filename: "" })).toBeNull();
    expect(
      parseTab({ kind: "attachment", attachmentId: "a", filename: "x", contentType: 42 }),
    ).toBeNull();
    expect(parseTabs([undefined, attachment("a"), attachment("a")])).toEqual([
      attachment("a"),
      chat,
    ]);
    expect(parseTabs(null)).toEqual([chat]);
  });

  it("removes retired tabs and restores Chat when a retired tab led the saved layout", () => {
    expect(parseTabs([{ kind: "tasks" }, attachment("a"), chat])).toEqual([chat, attachment("a")]);
    expect(
      parseTabs([
        { kind: "panel", panel: "threads" },
        attachment("b"),
        chat,
        { kind: "panel", panel: "attachments" },
        attachment("a"),
      ]),
    ).toEqual([chat, attachment("b"), attachment("a")]);
  });

  it("preserves a leading attachment and the relative order of surviving tabs", () => {
    expect(
      parseTabs([
        attachment("a"),
        { kind: "panel", panel: "members" },
        chat,
        { kind: "tasks" },
        attachment("b"),
      ]),
    ).toEqual([attachment("a"), chat, attachment("b")]);
  });
});
