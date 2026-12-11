import { useLayoutEffect, type RefObject } from "react";
import type { ComposerMentionRange } from "../model/composer-mentions";

// Electron's text controls expose OpaqueRange before it is in TypeScript's DOM types.
type TextValueRange = AbstractRange & { disconnect(): void };
type MentionTextarea = HTMLTextAreaElement & {
  createValueRange?(start: number, end: number): TextValueRange;
};

/** Paint the native text itself, including wrapped and scrolled lines. The registry is shared
 * by a channel and its open thread, so each editor owns only the ranges that it added. */
export function useComposerMentionHighlights(
  input: RefObject<HTMLTextAreaElement | null>,
  mentions: readonly ComposerMentionRange[],
  name = "maestro-mention",
): void {
  useLayoutEffect(() => {
    const field: MentionTextarea | null = input.current;
    if (!field?.createValueRange || !mentions.length || !globalThis.CSS?.highlights) return;
    const registry = CSS.highlights;
    const highlight = registry.get(name) ?? new Highlight();
    const ranges: TextValueRange[] = [];
    for (const { start, end } of mentions) {
      const range = field.createValueRange(start, end);
      ranges.push(range);
      highlight.add(range);
    }
    registry.set(name, highlight);
    return () => {
      for (const range of ranges) {
        highlight.delete(range);
        range.disconnect();
      }
      if (!highlight.size && registry.get(name) === highlight) registry.delete(name);
    };
  }, [input, mentions, name]);
}
