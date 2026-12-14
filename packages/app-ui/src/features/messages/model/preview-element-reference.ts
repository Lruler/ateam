import type { PreviewElementInspection } from "@ateam/client";
import { z } from "zod";

export const previewElementFence = "ateam-preview-element:v1";
/** Fence written by releases before the rename. Stored messages still carry it. */
const legacyPreviewElementFence = "done-preview-element:v1";
const suffix = "\n```";

function fencePrefix(fence: string): string {
  return "\n\n```" + fence + "\n";
}

const reference = z.object({
  page: z.string().min(1).max(512),
  selector: z.string().min(1).max(640),
  text: z.string().max(240).nullable(),
  preview: z.string().uuid().optional(),
});

export type PreviewElementReference = z.infer<typeof reference>;

function clean(value: string, max: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim()
    .slice(0, max);
}

export function previewElementReference(
  page: string,
  element: PreviewElementInspection,
): PreviewElementReference {
  return {
    page: clean(page, 512),
    selector: clean(element.selector, 640),
    text: element.text ? clean(element.text, 240) : null,
  };
}

export function encodePreviewElement(reference: PreviewElementReference): string {
  // Element text is page data. Escape internal mention syntax before putting it
  // in the message body, while keeping it reversible for the reference chip.
  const json = JSON.stringify(reference)
    .replace(/(?:ateam|silverhand|maestro):\/\//gi, (scheme) => scheme.replaceAll("/", "\\u002f"))
    .replaceAll("@", "\\u0040");
  return fencePrefix(previewElementFence) + json + suffix;
}

export function splitPreviewElementMessage(content: string): {
  body: string;
  element: PreviewElementReference | null;
} {
  const ending = content.trimEnd();
  if (!ending.endsWith(suffix)) return { body: content, element: null };
  for (const fence of [previewElementFence, legacyPreviewElementFence]) {
    const prefix = fencePrefix(fence);
    const start = ending.lastIndexOf(prefix);
    if (start <= 0) continue;
    const element = readPreviewElement(ending.slice(start + prefix.length, -suffix.length));
    if (element) return { body: content.slice(0, start), element };
  }
  return { body: content, element: null };
}

export function readPreviewElement(source: string): PreviewElementReference | null {
  if (source.length > 8192) return null;
  try {
    const result = reference.safeParse(JSON.parse(source));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
