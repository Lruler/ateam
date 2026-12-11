import { useLayoutEffect, type RefObject } from "react";
import { mentionDeletionRange, type ComposerMentionRange } from "../model/composer-mentions";

// Textareas have no beforeinput target ranges. For word and line commands,
// ask the native selection to extend to the same boundary the command uses.
const deleteGranularity = new Map([
  ["deleteWordBackward", "word"],
  ["deleteWordForward", "word"],
  ["deleteSoftLineBackward", "lineboundary"],
  ["deleteSoftLineForward", "lineboundary"],
  ["deleteHardLineBackward", "paragraphboundary"],
  ["deleteHardLineForward", "paragraphboundary"],
]);

export function useComposerMentionDeletion(
  ref: RefObject<HTMLTextAreaElement | null>,
  mentions: readonly ComposerMentionRange[],
  composing: boolean,
): void {
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input || composing || !mentions.length) return;

    const expandSelection = (backward: boolean) => {
      const range = mentionDeletionRange(
        input.value,
        input.selectionStart,
        input.selectionEnd,
        backward,
        mentions,
      );
      if (range) input.setSelectionRange(range.start, range.end, input.selectionDirection);
      return range;
    };
    const beforeDelete = (event: InputEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      const type = event.inputType;
      const granularity = deleteGranularity.get(type);
      if (
        !granularity &&
        type !== "deleteContentBackward" &&
        type !== "deleteContentForward" &&
        !(type === "deleteContent" && input.selectionStart !== input.selectionEnd)
      )
        return;
      const backward = type.endsWith("Backward");
      if (!granularity || input.selectionStart !== input.selectionEnd) {
        expandSelection(backward);
        return;
      }
      const selection = input.ownerDocument.getSelection();
      if (!selection?.modify) return;
      const caret = input.selectionStart;
      selection.modify("extend", backward ? "backward" : "forward", granularity);
      if (input.selectionStart === input.selectionEnd || !expandSelection(backward)) {
        input.setSelectionRange(caret, caret);
      }
      // The browser still performs the deletion and owns its undo transaction.
    };
    const beforeCut = (event: ClipboardEvent) => {
      if (!event.defaultPrevented && input.selectionStart !== input.selectionEnd) {
        expandSelection(false); // Enlarge before the browser copies the text as well as deleting it.
      }
    };
    input.addEventListener("beforeinput", beforeDelete);
    input.addEventListener("cut", beforeCut);
    return () => {
      input.removeEventListener("beforeinput", beforeDelete);
      input.removeEventListener("cut", beforeCut);
    };
  }, [ref, mentions, composing]);
}
