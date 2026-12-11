import type { PreviewElementInspection } from "@silverhand/client";
import { z } from "zod";

export const previewElementFence = "done-preview-element:v1";
const prefix = "\n\n```" + previewElementFence + "\n";
const suffix = "\n```";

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
    .replace(/(?:silverhand|maestro):\/\//gi, (prefix) => prefix.replaceAll("/", "\\u002f"))
    .replaceAll("@", "\\u0040");
  return prefix + json + suffix;
}

export function splitPreviewElementMessage(content: string): {
  body: string;
  element: PreviewElementReference | null;
} {
  const ending = content.trimEnd();
  const start = ending.lastIndexOf(prefix);
  if (start <= 0 || !ending.endsWith(suffix)) return { body: content, element: null };
  const element = readPreviewElement(ending.slice(start + prefix.length, -suffix.length));
  return element ? { body: content.slice(0, start), element } : { body: content, element: null };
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
