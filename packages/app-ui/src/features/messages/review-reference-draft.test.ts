import { afterEach, expect, it, vi } from "vitest";
import {
  __resetComposerDraftCacheForTests,
  appendComposerReference,
  composerScopeKey,
  patchComposerDraftText,
  readComposerDraft,
  subscribeComposerDraft,
} from "./composer-draft-cache";

afterEach(__resetComposerDraftCacheForTests);

it("appends a review without moving any existing mention or touching the main group or a sibling thread", () => {
  const target = composerScopeKey("room", "original");
  const main = composerScopeKey("room");
  const other = composerScopeKey("room", "sibling");
  const mentions = [{ start: 0, label: "unfinished", kind: "literal" as const }];
  patchComposerDraftText(target, "unfinished", 3, mentions);
  patchComposerDraftText(main, "main text", 4);
  patchComposerDraftText(other, "sibling text", 4);
  const listen = vi.fn(),
    unrelated = vi.fn();
  const unsubscribe = subscribeComposerDraft(target, listen);
  const unsubscribeMain = subscribeComposerDraft(main, unrelated);
  appendComposerReference(target, "> docs/guide.md\n> +New text");
  const expected = "unfinished\n\n> docs/guide.md\n> +New text\n\n";
  expect(readComposerDraft(target)).toMatchObject({
    text: expected,
    caret: expected.length,
    mentions,
  });
  expect(readComposerDraft(main)?.text).toBe("main text");
  expect(readComposerDraft(other)?.text).toBe("sibling text");
  expect(listen).toHaveBeenCalledWith({
    type: "reference-appended",
    text: expected,
    caret: expected.length,
  });
  expect(unrelated).not.toHaveBeenCalled();
  unsubscribe();
  unsubscribeMain();
});
