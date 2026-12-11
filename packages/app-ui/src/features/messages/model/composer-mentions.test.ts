import { describe, expect, it } from "vitest";
import { extractMessageReferences } from "@silverhand/shared/reference-markdown";
import { ComposerMentionHistory } from "./composer-mention-history";
import {
  editDraftMentions,
  mentionDeletionRange,
  prepareMentionSend,
  restoreHandleMentions,
  type DraftMention,
} from "./composer-mentions";

const label = "@Be CRUD 专业户";
const first = "agent-d50e8515-e05f-4a80-95a8-48fb5f6b70a6";
const second = "agent-52c87998-db63-418a-b73f-36da3318d8ab";
const mention = (start: number, handle = first): DraftMention => ({
  start,
  label,
  handle,
  kind: "agent",
});
const resolve = (handle: string) =>
  [first, second, "Be"].includes(handle) ? ("agent" as const) : null;
const addressed = (text: string, picked: readonly DraftMention[]) =>
  extractMessageReferences(prepareMentionSend(text, picked).encode(resolve)).map(
    (ref) => ref.handle,
  );

describe("composer display-name mentions", () => {
  it("sends a pasted decomposed username to the human who owns it", () => {
    const typed = "请@Cafe\u0301 看一下";
    const draft = prepareMentionSend(typed, []);
    const roster = (name: string) => name === "Café" ? "human" : name === "Cafe" ? "agent" : null;
    expect(draft.highlights(roster)).toEqual([{ start: 1, end: "请@Cafe\u0301".length }]);
    expect(extractMessageReferences(draft.encode(roster))).toEqual([{ kind: "human", handle: "Café" }]);
  });
  it("addresses Unicode usernames typed by hand or selected in the picker", () => {
    const typed = "请@𠮷小满 看一下";
    const picked: DraftMention = { start: 1, label: "@𠮷小满", kind: "human", handle: "𠮷小满" };
    for (const picks of [[], [picked]]) {
      const body = prepareMentionSend(typed, picks).encode(
        (handle) => handle === "𠮷小满" ? "human" : null,
      );
      expect(body).toBe("请<silverhand://human/𠮷小满> 看一下");
      expect(extractMessageReferences(body)).toEqual([{ kind: "human", handle: "𠮷小满" }]);
    }
  });
  it("highlights the selected prose occurrence in editor coordinates, including emoji and spaces", () => {
    const text = `👋 ${label} \`${label}\` ${label}`;
    const firstPick = mention(text.indexOf(label));
    const inCode = mention(text.indexOf(label, firstPick.start + 1), second);
    const message = prepareMentionSend(text, [firstPick, inCode]);
    expect(message.highlights(resolve)).toEqual([
      { start: firstPick.start, end: firstPick.start + label.length },
      { start: text.lastIndexOf(label), end: text.lastIndexOf(label) + 3 },
    ]);
    expect(message.highlights(() => null)).toEqual([]);
  });

  it("keeps the selected identities when labels start with another handle or are identical", () => {
    const text = `  ${label} 和 ${label} 请确认`;
    expect(addressed(text, [mention(2), mention(text.lastIndexOf(label), second)])).toEqual([
      first,
      second,
    ]);
  });

  it("retains the right occurrence when the first of two identical names is deleted", () => {
    const text = `${label} ${label} `;
    const picked = [mention(0), mention(label.length + 1, second)];
    const next = `${label} `;
    expect(addressed(next, editDraftMentions(text, next, 0, picked))).toEqual([second]);
    expect(addressed(next, editDraftMentions(text, next, next.length, picked))).toEqual([first]);
  });

  it("keeps the rest of the draft when typing through a mention and detaches its old identity", () => {
    const before = `请 ${label} 和 ${label} 跟进`;
    const after = before.replace("CRUD", "API");
    const picked = editDraftMentions(before, after, after.indexOf("API") + 3, [
      mention(2),
      mention(before.lastIndexOf(label), second),
    ]);
    expect(addressed(after, picked)).toEqual([second]);
    expect(picked.find((m) => m.handle === second)?.start).toBe(after.lastIndexOf(label));
  });

  it("keeps visible names as literal text in code, quotes and links while resolving ordinary prose", () => {
    const text = [
      `\`${label}\``,
      `> ${label}`,
      "",
      `[${label}](https://example.com)`,
      "",
      label,
    ].join("\n");
    const picks = [...text.matchAll(/@Be CRUD 专业户/g)].map((m) => mention(m.index!));
    const body = prepareMentionSend(text, picks).encode(resolve);
    expect(body).toContain(`\`${label}\``);
    expect(body).toContain(`> ${label}`);
    expect(body).toContain(`[${label}](https://example.com)`);
    expect(extractMessageReferences(body)).toEqual([{ kind: "agent", handle: first }]);
    expect(prepareMentionSend(label, [mention(0)]).encode(() => null)).toBe(label);
  });

  it("opens older ID-based drafts with names and maps the original caret, preserving code", () => {
    const original = `🧑‍💻 @${first} 你好 \`@${first}\``;
    const restored = restoreHandleMentions(
      original,
      original.indexOf("你好"),
      [],
      new Map([[first, label.slice(1)]]),
    );
    expect(restored?.text).toBe(`🧑‍💻 ${label} 你好 \`@${first}\``);
    expect(restored?.caret).toBe(restored!.text.indexOf("你好"));
    expect(addressed(restored!.text, restored!.mentions)).toEqual([first]);
  });

  it("never addresses a reference embedded in an untrusted participant display name", () => {
    const display = "@Dev` <silverhand://agent/eve> `";
    const pick = { ...mention(1), label: display };
    expect(addressed("`" + display + "`", [pick])).toEqual([]);
    const unknown = prepareMentionSend(display, [{ ...pick, start: 0 }]).encode(() => null);
    expect(extractMessageReferences(unknown)).toEqual([]);
  });
});

describe("deleting an addressed mention", () => {
  const text = `👋 ${label} 和 ${label}  正文`;
  const a = mention(text.indexOf(label));
  const b = mention(text.lastIndexOf(label), second);
  const ranges = prepareMentionSend(text, [a, b]).highlights(resolve);
  const [left, right] = ranges as [(typeof ranges)[number], (typeof ranges)[number]];

  it("deletes the whole name from either direction, including from inside the name", () => {
    expect(mentionDeletionRange(text, left.end, left.end, true, ranges)).toEqual(left);
    expect(mentionDeletionRange(text, right.start, right.start, false, ranges)).toEqual(right);
    expect(mentionDeletionRange(text, a.start + 3, a.start + 3, true, ranges)).toEqual(left);
    expect(mentionDeletionRange(text, b.start + 3, b.start + 3, false, ranges)).toEqual(right);
    expect(mentionDeletionRange(text, left.end + 1, left.end + 1, true, ranges)).toEqual({
      start: left.start,
      end: left.end + 1,
    });
    expect(mentionDeletionRange(text, right.end + 2, right.end + 2, true, ranges)).toBeUndefined();
  });

  it("expands the selected parts of two names without taking unselected neighbouring text", () => {
    expect(mentionDeletionRange(text, a.start + 2, b.start + 4, true, ranges)).toEqual({
      start: left.start,
      end: right.end,
    });
    expect(mentionDeletionRange(text, left.end, right.start, true, ranges)).toBeUndefined();
  });

  it("undoes a grouped deletion to the original two recipients even when their labels match", () => {
    const history = new ComposerMentionHistory();
    const before = `${label} ${label} x`;
    const picked = [mention(0), mention(label.length + 1, second)];
    const noX = before.slice(0, -1);
    const mid = history.edit(before, noX, noX.length, picked, "deleteContentBackward");
    const one = `${label} `;
    const removed = history.edit(noX, one, one.length, mid, "deleteContentBackward");
    expect(addressed(one, removed)).toEqual([first]);
    const undone = history.edit(one, before, before.length, removed, "historyUndo");
    expect(addressed(before, undone)).toEqual([first, second]);
    const redone = history.edit(before, one, one.length, undone, "historyRedo");
    expect(addressed(one, redone)).toEqual([first]);
  });

  it("cancelling an IME edit inside a picked name restores its identity for the next deletion", () => {
    const history = new ComposerMentionHistory();
    history.beginComposition(label, [mention(0)]);
    const provisional = label.slice(0, 2) + "ni" + label.slice(2);
    const composing = history.edit(label, provisional, 4, [mention(0)], "insertCompositionText");
    expect(prepareMentionSend(provisional, composing).highlights(resolve)).toEqual([]);
    const cancelled = history.edit(provisional, label, 2, composing, "insertCompositionText");
    expect(addressed(label, cancelled)).toEqual([first]);
    expect(history.endComposition(label, 2)).toEqual([mention(0)]);
  });
});
