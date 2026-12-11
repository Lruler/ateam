import { formatReferenceToken, type ReferenceKind } from "@silverhand/shared";
import { findShorthandRanges } from "@silverhand/shared/reference-markdown";
import type { ComposerMentionResolver } from "./composer-picker";
import { findComposerLinks } from "./composer-links";

/** The editor and its caret use the visible label. Delivery uses the handle selected in the picker. */
interface MentionRange {
  readonly start: number;
  readonly label: string;
}
export type DraftMention = MentionRange &
  (
    | { readonly kind: ReferenceKind; readonly handle: string }
    | { readonly kind: "literal"; readonly handle?: undefined }
    | { readonly kind: "channel"; readonly token: string; readonly handle?: undefined }
  );

export { isGeneratedAgentHandle } from "@/lib/mention-resolution";

/** Native text fields report the full value and post-edit caret. The caret distinguishes
 * deleting the first of two identical labels from deleting the second. Edits inside a
 * name turn that occurrence back into ordinary text. */
export function draftEditRange(before: string, after: string, caret: number) {
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > 0 && newEnd > caret && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  let start = 0;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  return { start, oldEnd, newEnd };
}

export function editDraftMentions(
  before: string,
  after: string,
  caret: number,
  mentions: readonly DraftMention[],
  range?: ReturnType<typeof draftEditRange>,
): readonly DraftMention[] {
  if (!mentions.length || before === after) return mentions;
  const { start, oldEnd, newEnd } = range ?? draftEditRange(before, after, caret);
  const last = mentions[mentions.length - 1]!;
  if (last.start + last.label.length <= start) return mentions;
  const delta = after.length - before.length;
  const next: DraftMention[] = [];
  for (const mention of mentions) {
    if (mention.start + mention.label.length <= start) next.push(mention);
    else if (mention.start >= oldEnd) next.push({ ...mention, start: mention.start + delta });
    else if (mention.kind === "channel" || (mention.kind === "literal" && mention.label !== "@")) {
      // Editing a channel name removes navigation, not the protection around
      // directory text: an @ inside that title must not become a new recipient.
      const from = mention.start < start ? mention.start : newEnd;
      const to =
        mention.start + mention.label.length > oldEnd
          ? mention.start + mention.label.length + delta
          : start;
      if (from < to) next.push({ start: from, label: after.slice(from, to), kind: "literal" });
    } else if (mention.start < start && after[mention.start] === "@") {
      // The user edited the selected name. Its surviving @ must not address an
      // unrelated person whose handle happens to be the first word of the label.
      next.push({ start: mention.start, label: "@", kind: "literal" });
    }
  }
  return next;
}

export type ComposerMentionRange = { start: number; end: number };

/** Expand only a deletion that touches a mention. The picker's single trailing
 * space belongs to a backward deletion when the caret is immediately after it. */
export function mentionDeletionRange(
  text: string,
  start: number,
  end: number,
  backward: boolean,
  mentions: readonly ComposerMentionRange[],
): ComposerMentionRange | undefined {
  if (start !== end) {
    let from = start;
    let to = end;
    for (const mention of mentions) {
      if (mention.start >= end) break;
      if (mention.end > start) {
        from = Math.min(from, mention.start);
        to = Math.max(to, mention.end);
      }
    }
    return from === start && to === end ? undefined : { start: from, end: to };
  }
  for (const mention of mentions) {
    if (mention.start > start) break;
    if (backward) {
      const followingSpace = start === mention.end + 1 && text[mention.end] === " ";
      if (mention.start < start && (start <= mention.end || followingSpace)) {
        return { start: mention.start, end: Math.max(start, mention.end) };
      }
    } else if (mention.start <= start && start < mention.end) {
      return mention;
    }
  }
}

type SendEdit = {
  start: number;
  end: number;
  literal: string;
  editorRange: ComposerMentionRange;
  pickedKind?: ReferenceKind;
  handle?: string;
  channelToken?: string;
};

function resolvedKind(edit: SendEdit, resolve: ComposerMentionResolver): ReferenceKind | null {
  if (!edit.handle) return null;
  const kind = resolve(edit.handle, edit.pickedKind);
  return !edit.pickedKind || edit.pickedKind === kind ? kind : null;
}

/** A display name is directory data, even when a pick is in code or a quote.
 * Keep ordinary names readable and prevent Markdown delimiters supplied by a
 * name from closing the surrounding syntax or introducing another address. */
function literalName(label: string): string {
  return label.replace(/[!-~]|[\x00-\x1f\x7f]/g, (ch) =>
    /[A-Za-z0-9@]/.test(ch) ? ch : `&#${ch.charCodeAt(0)};`,
  );
}

/** Parse with the real handles and keep the visible name for picks outside
 * an addressable Markdown position. All edits use offsets in the same string. */
export function prepareMentionSend(text: string, mentions: readonly DraftMention[]) {
  const parts: string[] = [];
  const picks: SendEdit[] = [];
  let cursor = 0;
  let delta = 0;
  for (const mention of mentions) {
    if (mention.start < cursor || !text.startsWith(mention.label, mention.start)) continue;
    const token =
      mention.kind === "channel"
        ? mention.token
        : mention.kind === "literal"
          ? "@"
          : "@" + mention.handle;
    parts.push(text.slice(cursor, mention.start), token);
    const start = mention.start + delta;
    picks.push({
      editorRange: {
        start: mention.start,
        end: mention.start + mention.label.length,
      },
      start,
      end: start + token.length,
      literal:
        mention.kind === "channel"
          ? "#" + literalName(mention.label.slice(1))
          : literalName(mention.label),
      pickedKind: mention.kind === "agent" || mention.kind === "human" ? mention.kind : undefined,
      channelToken: mention.kind === "channel" ? mention.token : undefined,
    });
    delta += token.length - mention.label.length;
    cursor = mention.start + mention.label.length;
  }
  parts.push(text.slice(cursor));
  const probe = parts.join("");
  const trimOffset = probe.length - probe.trimStart().length;
  // Selected channels keep their wire coordinate, while code and link labels
  // keep the readable label. Channel names never become person mentions.
  const links =
    probe.includes("@") || picks.some((p) => p.channelToken)
      ? findComposerLinks(probe.trim()).map((r) => ({
          ...r,
          start: r.start + trimOffset,
          end: r.end + trimOffset,
        }))
      : [];
  const channels = links.filter((r) => r.kind === "channel");
  for (const pick of picks) {
    if (pick.channelToken && !channels.some((r) => r.start === pick.start && r.end === pick.end))
      pick.channelToken = undefined;
  }
  // Preserve the send path's existing whitespace and Markdown semantics.
  const edits = [...picks];
  let needsRoster = false;
  let i = 0;
  let toEditorOffset = 0;
  for (const match of findShorthandRanges(probe.trim())) {
    const start = match.start + trimOffset;
    const end = match.end + trimOffset;
    // GFM bare URLs are text to CommonMark's addressing parser. Do not rewrite
    // their query/fragment into references, or a URL can silently summon an agent.
    if (links.some((r) => r.kind === "link" && r.start < end && r.end > start)) continue;
    while (i < picks.length && picks[i]!.end <= start) {
      const pick = picks[i++]!;
      toEditorOffset += pick.editorRange.end - pick.editorRange.start - (pick.end - pick.start);
    }
    const pick = picks[i];
    if (pick && pick.start < end) {
      if (pick.start !== start || pick.end !== end) continue;
      pick.handle = match.handle;
    } else {
      edits.push({
        start,
        end,
        literal: probe.slice(start, end),
        handle: match.handle,
        editorRange: { start: start + toEditorOffset, end: end + toEditorOffset },
      });
    }
    needsRoster = true;
  }
  edits.sort((a, b) => a.start - b.start);
  return {
    canResolve: (rosterKnown: boolean) => rosterKnown || !needsRoster,
    highlights: (resolve: ComposerMentionResolver): ComposerMentionRange[] =>
      edits
        .filter((edit) => edit.channelToken || resolvedKind(edit, resolve))
        .map((edit) => edit.editorRange),
    encode(resolve: ComposerMentionResolver): string {
      const result: string[] = [];
      let from = 0;
      for (const edit of edits) {
        const kind = resolvedKind(edit, resolve);
        const replacement =
          edit.channelToken ??
          (edit.handle && kind
            ? formatReferenceToken({ kind, handle: edit.handle })
            : edit.literal);
        result.push(probe.slice(from, edit.start), replacement);
        from = edit.end;
      }
      return (result.join("") + probe.slice(from)).trim();
    },
  };
}

/** Upgrade unsent drafts written by the old picker once this conversation's roster arrives. */
export function restoreHandleMentions(
  text: string,
  caret: number,
  mentions: readonly DraftMention[],
  labels: ReadonlyMap<string, string>,
): { text: string; caret: number; mentions: readonly DraftMention[] } | null {
  if (!labels.size || !text.includes("@agent-")) return null;
  const replacements: Array<DraftMention & { kind: "agent" }> = [];
  const links = findComposerLinks(text);
  for (const match of findShorthandRanges(text)) {
    const name = labels.get(match.handle);
    if (
      !name ||
      links.some((r) => r.start < match.end && r.end > match.start) ||
      mentions.some((m) => m.start < match.end && m.start + m.label.length > match.start)
    )
      continue;
    replacements.push({
      start: match.start,
      label: "@" + name,
      handle: match.handle,
      kind: "agent",
    });
  }
  if (!replacements.length) return null;
  let next = text;
  let nextCaret = caret;
  let bindings = [...mentions];
  for (const pick of replacements.reverse()) {
    const end = pick.start + 1 + pick.handle.length;
    const diff = pick.label.length - (end - pick.start);
    next = next.slice(0, pick.start) + pick.label + next.slice(end);
    if (nextCaret >= end) nextCaret += diff;
    else if (nextCaret > pick.start) nextCaret = pick.start + pick.label.length;
    bindings = bindings.map((m) => (m.start >= end ? { ...m, start: m.start + diff } : m));
    bindings.push(pick);
  }
  return { text: next, caret: nextCaret, mentions: bindings.sort((a, b) => a.start - b.start) };
}
