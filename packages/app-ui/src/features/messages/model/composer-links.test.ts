import { describe, it, expect } from "vitest";
import { extractMessageReferences } from "@silverhand/shared/reference-markdown";
import { findComposerLinks } from "./composer-links";
import {
  editDraftMentions,
  mentionDeletionRange,
  prepareMentionSend,
  type DraftMention,
} from "./composer-mentions";
import { ComposerMentionHistory } from "./composer-mention-history";

const token = "<maestro://workspace/研发/联调%20验收>";
const channel = (start: number, target = token): Extract<DraftMention, { kind: "channel" }> => ({
  start,
  label: "#联调 验收",
  kind: "channel",
  token: target,
});
const resolve = (name: string) => (name === "Alice" ? ("agent" as const) : null);

describe("composer links", () => {
  it("preserves URL query and fragment bytes instead of rewriting them as people", () => {
    const text = "https://example.com/?owner=@Alice#@Alice";
    const plain = prepareMentionSend(text, []);
    expect(plain.encode(resolve)).toBe(text);
    expect(plain.canResolve(false)).toBe(true);
    expect(plain.highlights(resolve)).toEqual([]);
    expect(prepareMentionSend(`    ${text}  `, []).encode(resolve)).toBe(text);
    const mixed = `${text} #联调 验收 @Alice`;
    const prepared = prepareMentionSend(mixed, [channel(mixed.indexOf("#联调"))]);
    expect(prepared.encode(resolve)).toBe(`${text} ${token} <silverhand://agent/Alice>`);
  });

  it("uses the message dialect for bare URLs, named links and reference links, leaving code and images alone", () => {
    const source = [
      "https://example.com/path?q=a#part 和 www.example.org.",
      "[需求文档](https://example.com/doc) [设计][doc]",
      "`https://example.com/code` ![图片](https://example.com/image)",
      "",
      "```text\nhttps://example.com/fenced\n```",
      "[doc]: https://example.com/design",
    ].join("\n");
    expect(findComposerLinks(source).map((r) => source.slice(r.start, r.end))).toEqual([
      "https://example.com/path?q=a#part",
      "www.example.org",
      "[需求文档](https://example.com/doc)",
      "[设计][doc]",
    ]);
  });

  it("keeps editor offsets for emoji and BOM, and never treats URL fragments or labelled internal URLs as channel refs", () => {
    const source = `\uFEFF👋 ${token} #conv:AbC123_-xyZ789qR https://example.com/#conv:AbC123_-xyZ789qR [fake](maestro://workspace/研发/联调%20验收) \`${token}\``;
    expect(findComposerLinks(source).map((r) => [r.kind, source.slice(r.start, r.end)])).toEqual([
      ["channel", token],
      ["channel", "#conv:AbC123_-xyZ789qR"],
      ["link", "https://example.com/#conv:AbC123_-xyZ789qR"],
    ]);
    expect(findComposerLinks("[bad](javascript:alert(1))")).toEqual([]);
  });
});

describe("selected channel labels", () => {
  it("keeps two identically named channels in their own projects and preserves adjacent person addressing", () => {
    const text = "👋 #联调 验收 和 @Alice 参考 #联调 验收";
    const picks: DraftMention[] = [
      channel(text.indexOf("#")),
      { start: text.indexOf("@"), label: "@Alice", kind: "agent", handle: "Alice" },
      channel(text.lastIndexOf("#"), "<maestro://workspace/其他项目/联调%20验收>"),
    ];
    const message = prepareMentionSend(text, picks);
    expect(message.highlights(resolve)).toEqual(
      picks.map((p) => ({ start: p.start, end: p.start + p.label.length })),
    );
    const sent = message.encode(resolve);
    expect(sent).toContain(token);
    expect(sent).toContain("<maestro://workspace/其他项目/联调%20验收>");
    expect(extractMessageReferences(sent)).toEqual([{ kind: "agent", handle: "Alice" }]);
    expect(prepareMentionSend("#联调 验收", [channel(0)]).canResolve(false)).toBe(true);
  });

  it("deletes a channel as a whole, then restores the original target on native undo", () => {
    const pick = channel(2),
      text = `去 ${pick.label} 讨论`;
    const range = prepareMentionSend(text, [pick]).highlights(resolve);
    expect(
      mentionDeletionRange(
        text,
        pick.start + pick.label.length + 1,
        pick.start + pick.label.length + 1,
        true,
        range,
      ),
    ).toEqual({ start: pick.start, end: pick.start + pick.label.length + 1 });
    const history = new ComposerMentionHistory();
    const after = "去 讨论";
    expect(history.edit(text, after, 2, [pick], "deleteContentBackward")).toEqual([]);
    const restored = history.edit(after, text, text.length, [], "historyUndo")!;
    expect(prepareMentionSend(text, restored).encode(resolve)).toBe(`去 ${token} 讨论`);
    const edited = text.replace("验收", "测试");
    const editedPicks = editDraftMentions(text, edited, edited.indexOf("测试") + 2, [pick]);
    expect(prepareMentionSend(edited, editedPicks).highlights(resolve)).toEqual([]);
    expect(prepareMentionSend(edited, editedPicks).encode(resolve)).not.toContain("maestro://");
  });

  it("never turns a person-like word inside an edited channel label into a recipient", () => {
    const before = "#讨论 @Alice 然后 @Alice";
    const pick: DraftMention = {
      ...channel(0),
      label: "#讨论 @Alice",
      token: "<maestro://workspace/研发/讨论%20@Alice>",
    };
    const after = before.replace("#讨论", "#新讨论");
    const changed = editDraftMentions(before, after, 2, [pick]);
    expect(prepareMentionSend(after, changed).encode(resolve)).toBe(
      "&#35;新讨论 @Alice 然后 <silverhand://agent/Alice>",
    );
    const twice = after.replace("新", "再新");
    const changedAgain = editDraftMentions(after, twice, 3, changed);
    const sent = prepareMentionSend(twice, changedAgain).encode(resolve);
    expect(sent).toContain("@Alice 然后 <silverhand://agent/Alice>");
    expect(extractMessageReferences(sent)).toEqual([{ kind: "agent", handle: "Alice" }]);
    const tail = before.slice(3);
    const tailPicks = editDraftMentions(before, tail, 0, [pick]);
    expect(prepareMentionSend(tail, tailPicks).encode(resolve)).toBe(
      "@Alice 然后 <silverhand://agent/Alice>",
    );
  });

  it("keeps selected labels readable in code and link labels without turning channel names into person mentions", () => {
    const text = "`#联调 验收` [#联调 验收](https://example.com) #联调 验收";
    const picks = [...text.matchAll(/#联调 验收/g)].map((m) => channel(m.index!));
    const prepared = prepareMentionSend(text, picks);
    expect(prepared.encode(resolve)).toBe(
      `\`#联调 验收\` [#联调 验收](https://example.com) ${token}`,
    );
    expect(prepared.highlights(resolve)).toEqual([
      { start: text.lastIndexOf("#"), end: text.length },
    ]);
    const hostile: DraftMention = { ...channel(0), label: "#讨论 @Alice" };
    expect(
      extractMessageReferences(prepareMentionSend(hostile.label, [hostile]).encode(resolve)),
    ).toEqual([]);
  });
});
