import { draftEditRange, editDraftMentions, type DraftMention } from "./composer-mentions";

type Edit = {
  start: number;
  removed: string;
  inserted: string;
  before: readonly DraftMention[];
  after: readonly DraftMention[];
};

/** The textarea owns text undo. Replay its changed slices to restore the matching
 * recipient bindings, even when one native undo groups several input events. */
export class ComposerMentionHistory {
  private edits: Edit[] = [];
  private cursor = 0;
  private composition?: { text: string; mentions: readonly DraftMention[] };

  clear(): void {
    this.edits = [];
    this.cursor = 0;
    this.composition = undefined;
  }

  beginComposition(text: string, mentions: readonly DraftMention[]): void {
    this.composition ??= { text, mentions };
  }

  endComposition(text: string, caret: number): readonly DraftMention[] | undefined {
    const base = this.composition;
    if (!base) return;
    this.composition = undefined;
    return this.edit(base.text, text, caret, base.mentions, "insertCompositionText");
  }

  edit(
    before: string,
    after: string,
    caret: number,
    previous: readonly DraftMention[],
    inputType?: string,
  ): readonly DraftMention[] {
    if (this.composition) {
      const base = this.composition;
      return editDraftMentions(base.text, after, caret, base.mentions);
    }
    if (!inputType) {
      this.clear();
      return editDraftMentions(before, after, caret, previous);
    }
    if (before === after) return previous;
    if (inputType === "historyUndo" || inputType === "historyRedo") {
      const restored = this.replay(before, after, inputType === "historyUndo");
      if (restored) return restored;
      this.clear();
      return editDraftMentions(before, after, caret, previous);
    }
    this.edits.length = this.cursor; // A fresh edit discards the browser's redo branch.
    if (!previous.length && !this.cursor) return previous;
    const range = draftEditRange(before, after, caret);
    const next = editDraftMentions(before, after, caret, previous, range);
    this.edits.push({
      start: range.start,
      removed: before.slice(range.start, range.oldEnd),
      inserted: after.slice(range.start, range.newEnd),
      before: previous,
      after: next,
    });
    this.cursor++;
    return next;
  }

  private replay(
    before: string,
    after: string,
    undo: boolean,
  ): readonly DraftMention[] | undefined {
    let text = before;
    let cursor = this.cursor;
    while (undo ? cursor > 0 : cursor < this.edits.length) {
      const edit = this.edits[undo ? cursor - 1 : cursor]!;
      const remove = undo ? edit.inserted : edit.removed;
      const insert = undo ? edit.removed : edit.inserted;
      if (edit.start > text.length || !text.startsWith(remove, edit.start)) return;
      text = text.slice(0, edit.start) + insert + text.slice(edit.start + remove.length);
      cursor += undo ? -1 : 1;
      if (text === after) {
        this.cursor = cursor;
        return undo ? edit.before : edit.after;
      }
    }
  }
}
