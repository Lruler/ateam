/// <reference lib="dom" />

import type { WebContents } from "electron";
import { randomUUID } from "node:crypto";
import type { AgentPreviewAction, AgentPreviewResult } from "@silverhand/shared";

const WORLD = 199;
type PageAction = (
  | { kind: "snapshot"; snapshot: string }
  | Extract<AgentPreviewAction, { kind: "click" }>
) & { deadline: number };

export function runPreviewPageAction(
  contents: WebContents,
  action: Extract<AgentPreviewAction, { kind: "snapshot" | "click" }>,
  deadline: number,
): Promise<AgentPreviewResult> {
  const input: PageAction =
    action.kind === "snapshot"
      ? { ...action, snapshot: randomUUID(), deadline }
      : { ...action, deadline };
  const code = `(${previewPageAction.toString()})(${JSON.stringify(input)})`;
  return contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
}

export async function capturePreviewJpeg(
  contents: WebContents,
  maxDimension: number,
  quality: number,
): Promise<Buffer | null> {
  const image = await contents.capturePage(undefined, { stayHidden: true });
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const resized =
    scale === 1
      ? image
      : image.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
        });
  return resized.toJPEG(quality);
}

// Runs in a fixed isolated world. Target ids refer to actual nodes from the
// last snapshot and never become selectors, source code or coordinates.
function previewPageAction(action: PageAction): AgentPreviewResult {
  if (Date.now() >= action.deadline) return { kind: "error", code: "failed" };
  type Target = { element: HTMLElement; label: string; destination: string };
  const world = globalThis as typeof globalThis & {
    doneAgentPreview?: { url: string; targets: Map<string, Target> };
  };
  const reachable = (element: Element) => {
    if (!(element instanceof HTMLElement) || element.matches(":disabled, [aria-disabled='true']")) {
      return false;
    }
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return false;
    return element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  };
  const labelOf = (element: HTMLElement) =>
    (
      element.getAttribute("aria-label") ||
      element.innerText ||
      element.getAttribute("title") ||
      element.getAttribute("role") ||
      element.localName
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
  const destinationOf = (element: HTMLElement) => {
    if (element instanceof HTMLAnchorElement) return JSON.stringify([element.href, element.target]);
    if (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) {
      return JSON.stringify([
        element.type,
        element.name,
        element.value,
        element.form?.action,
        element.form?.method,
        element.getAttribute("formaction"),
        element.getAttribute("formmethod"),
        element.getAttribute("formtarget"),
        element.form?.target,
      ]);
    }
    return "";
  };

  if (action.kind === "click") {
    const snapshot = world.doneAgentPreview;
    const target = snapshot?.targets.get(action.target);
    if (
      !snapshot ||
      !target ||
      snapshot.url !== location.href ||
      !target.element.isConnected ||
      !reachable(target.element) ||
      labelOf(target.element) !== target.label ||
      destinationOf(target.element) !== target.destination
    ) {
      return { kind: "error", code: "stale_target" };
    }
    target.element.click();
    return { kind: "clicked" };
  }

  const targets = new Map<string, Target>();
  const elements = document.querySelectorAll(
    "a[href], button, summary, input[type=button], input[type=checkbox], input[type=radio], input[type=submit], " +
      "[role=button], [role=tab], [role=checkbox], [role=radio], [role=link], [role=switch], [role=menuitem]",
  );
  for (const element of Array.from(elements)) {
    if (element instanceof HTMLElement && reachable(element)) {
      const id = `${action.snapshot}:${targets.size + 1}`;
      targets.set(id, { element, label: labelOf(element), destination: destinationOf(element) });
      if (targets.size >= 80) break;
    }
  }
  world.doneAgentPreview = { url: location.href, targets };
  return {
    kind: "snapshot",
    url: (location.origin + location.pathname).slice(0, 2048),
    title: document.title.slice(0, 200),
    text: (document.body?.innerText ?? "").slice(0, 6000),
    targets: Array.from(targets, ([id, { label }]) => ({ id, label })),
  };
}
