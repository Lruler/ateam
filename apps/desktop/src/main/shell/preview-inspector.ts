/// <reference lib="dom" />

import type { WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PreviewElementInspection, PreviewInspectorAction } from "@silverhand/client";

const WORLD = 198;
const actions = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pick") }).strict(),
  z.object({ kind: z.literal("cancel") }).strict(),
  z.object({ kind: z.literal("restore"), selection: z.string().uuid() }).strict(),
  z
    .object({
      kind: z.literal("apply"),
      selection: z.string().uuid(),
      text: z.string().max(4096),
    })
    .strict(),
]);

export function parseInspectorAction(value: unknown): PreviewInspectorAction {
  return actions.parse(value);
}

type PageAction =
  | Exclude<PreviewInspectorAction, { kind: "pick" }>
  | { kind: "pick"; selection: string };

export function inspectPreview(
  contents: WebContents,
  action: PreviewInspectorAction,
): Promise<PreviewElementInspection | null> {
  const input: PageAction =
    action.kind === "pick" ? { kind: "pick", selection: randomUUID() } : action;
  // A fixed function is serialized with typed data. No caller-supplied source
  // or selector crosses the bridge, and the guest has no Ateam preload.
  const code = `(${pageInspector.toString()})(${JSON.stringify(input)})`;
  return contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
}

/** Self-contained because Electron runs it in the guest's isolated world. */
function pageInspector(action: PageAction) {
  interface Selection {
    id: string;
    element: HTMLElement | SVGElement;
    text: Text | null;
  }
  const world = globalThis as typeof globalThis & {
    donePreviewInspector?: {
      selected?: Selection;
      cancel?: () => void;
      edits: WeakMap<Element, { node: Text; value: string }>;
    };
  };
  const state = (world.donePreviewInspector ??= { edits: new WeakMap() });
  const describe = ({ id, element, text }: Selection) => {
    const tag = element.localName;
    const classes = Array.from(element.classList)
      .slice(0, 2)
      .map((name) => "." + name)
      .join("");
    const suffix = element.id ? "#" + element.id : classes;
    const rect = element.getBoundingClientRect();
    const viewportWidth = Math.max(1, innerWidth);
    const viewportHeight = Math.max(1, innerHeight);
    const left = Math.min(viewportWidth, Math.max(0, rect.left));
    const top = Math.min(viewportHeight, Math.max(0, rect.top));
    const right = Math.min(viewportWidth, Math.max(left, rect.right));
    const bottom = Math.min(viewportHeight, Math.max(top, rect.bottom));
    return {
      selection: id,
      label: (tag + suffix).slice(0, 140),
      selector: selectorFor(element),
      pagePath: location.pathname.slice(0, 512),
      text: text?.data ?? null,
      edited: state.edits.has(element),
      anchor: {
        x: left / viewportWidth,
        y: top / viewportHeight,
        width: (right - left) / viewportWidth,
        height: (bottom - top) / viewportHeight,
      },
    };
  };

  function selectorFor(element: Element): string {
    const parts: string[] = [];
    let node: Element | null = element;
    while (node && parts.length < 16) {
      const root = node.getRootNode();
      const id = node.id && node.id.length <= 100 ? "#" + CSS.escape(node.id) : "";
      if (
        id &&
        (root instanceof Document || root instanceof ShadowRoot) &&
        root.querySelectorAll(id).length === 1
      ) {
        parts.unshift(id);
        if (!(root instanceof ShadowRoot)) break;
        parts.unshift(">>>");
        node = root.host;
        continue;
      }
      const parent: Element | null = node.parentElement;
      const siblings = parent?.children ?? (root instanceof ShadowRoot ? root.children : null);
      const matching = siblings
        ? Array.from(siblings).filter((child) => child.localName === node?.localName)
        : [];
      const tag = CSS.escape(node.localName);
      parts.unshift(
        matching.length > 1 ? `${tag}:nth-of-type(${matching.indexOf(node) + 1})` : tag,
      );
      if (!parent && root instanceof ShadowRoot) {
        parts.unshift(">>>");
        node = root.host;
      } else {
        node = parent;
      }
    }
    return parts.join(" > ").replaceAll(" > >>> > ", " >>> ").slice(-640);
  }

  if (action.kind === "cancel") {
    state.cancel?.();
    return null;
  }
  if (action.kind === "pick") {
    state.cancel?.();
    return new Promise((resolve) => {
      const outline = document.createElement("div");
      outline.style.cssText =
        "all:initial!important;position:fixed!important;pointer-events:none!important;" +
        "z-index:2147483647!important;box-sizing:border-box!important;display:none!important;" +
        "border:2px solid #3579f6!important;background:rgba(53,121,246,.10)!important;";
      outline.setAttribute("aria-hidden", "true");
      document.documentElement.append(outline);

      const candidate = (event: MouseEvent) =>
        event
          .composedPath()
          .find(
            (item): item is HTMLElement | SVGElement =>
              item instanceof HTMLElement || item instanceof SVGElement,
          );
      const highlight = (event: MouseEvent) => {
        if (!event.isTrusted) return;
        const rect = candidate(event)?.getBoundingClientRect();
        if (!rect) return;
        outline.style.setProperty("display", "block", "important");
        outline.style.setProperty("left", rect.x + "px", "important");
        outline.style.setProperty("top", rect.y + "px", "important");
        outline.style.setProperty("width", rect.width + "px", "important");
        outline.style.setProperty("height", rect.height + "px", "important");
      };
      const downAndUp = ["pointerdown", "pointerup", "mousedown", "mouseup"] as const;
      const suppress = (event: MouseEvent) => {
        if (!event.isTrusted) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const finish = (selected?: Selection) => {
        clearTimeout(timeout);
        state.cancel = undefined;
        window.removeEventListener("pointermove", highlight, true);
        window.removeEventListener("click", select, true);
        window.removeEventListener("keydown", key, true);
        for (const type of downAndUp) window.removeEventListener(type, suppress, true);
        outline.remove();
        if (selected) state.selected = selected;
        resolve(selected ? describe(selected) : null);
      };
      const select = (event: MouseEvent) => {
        if (!event.isTrusted || event.button !== 0) return;
        const element = candidate(event);
        if (!element) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const textNodes = Array.from(element.childNodes).filter(
          (node): node is Text => node instanceof Text && !!node.data.trim(),
        );
        const original = state.edits.get(element);
        const text =
          original?.node.parentNode === element
            ? original.node
            : textNodes.length === 1 && textNodes[0]!.data.length <= 4096
              ? textNodes[0]!
              : null;
        finish({ id: action.selection, element, text });
      };
      const key = (event: KeyboardEvent) => {
        if (!event.isTrusted || event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        finish();
      };
      window.addEventListener("pointermove", highlight, true);
      window.addEventListener("click", select, true);
      window.addEventListener("keydown", key, true);
      for (const type of downAndUp) window.addEventListener(type, suppress, true);
      const timeout = setTimeout(finish, 20_000);
      state.cancel = () => finish();
    });
  }

  const selected = state.selected;
  if (!selected || selected.id !== action.selection || !selected.element.isConnected) return null;
  const { element, text } = selected;
  if (action.kind === "restore") {
    const original = state.edits.get(element);
    if (original?.node.parentNode === element) {
      original.node.data = original.value;
      selected.text = original.node;
    }
    state.edits.delete(element);
    return describe(selected);
  }

  if (!text || text.parentNode !== element) return null;
  if (text.data !== action.text) {
    const original = state.edits.get(element);
    if (original?.node !== text) state.edits.set(element, { node: text, value: text.data });
    text.data = action.text;
  }
  return describe(selected);
}
