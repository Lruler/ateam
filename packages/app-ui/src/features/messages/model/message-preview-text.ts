import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { mayContainReference } from "@ateam/shared";
import {
  mentionDisplayLabel,
  resolveMention,
  type MentionDirectory,
} from "@/lib/mention-resolution";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";
import { classifyReferenceHref, isPluginLink } from "./reference-href";
import { MENTION_PREFIX, remarkRefs } from "./remark-refs";

interface PreviewNode {
  type: string;
  value?: string;
  alt?: string;
  checked?: boolean | null;
  url?: string;
  children?: PreviewNode[];
  data?: { hProperties?: Record<string, unknown> };
}

// Share the body's display policy, including quoted mentions and literal code.
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkRefs);

/** A reply excerpt with the same participant names as its message body. Resolved
 * names are emitted as text, never parsed again as Markdown or references. */
export function messagePreviewText(source: string, directory: MentionDirectory): string {
  if (!source.includes("@") && !mayContainReference(source)) return plainTextFromMarkdown(source);

  function text(node: PreviewNode): string {
    if (node.type === "link" && node.url) {
      const provenance = { properties: node.data?.hProperties };
      if (isPluginLink(provenance) && node.url.startsWith(MENTION_PREFIX)) {
        const name = node.url.slice(MENTION_PREFIX.length);
        const { agent, human } = resolveMention(name, directory);
        return `@${mentionDisplayLabel(agent, human) ?? name}`;
      }
      const ref = classifyReferenceHref(node.url, provenance);
      if (ref.arm === "reference") {
        const { kind, handle } = ref.reference;
        const agent = kind === "agent" ? directory.agentsByName?.get(handle) : undefined;
        const human = kind === "human" ? directory.humansByName?.get(handle) : undefined;
        return `@${mentionDisplayLabel(agent, human) ?? handle}`;
      }
      if (ref.arm === "locator") return plainTextFromMarkdown(`<${node.url}>`);
    }
    if (node.type === "break") return " ";
    if (node.value !== undefined) return node.value;
    if (node.alt !== undefined) return node.alt;
    const separator = ["root", "blockquote", "list", "listItem", "table", "tableRow"].includes(
      node.type,
    )
      ? " "
      : "";
    const checkbox =
      node.type === "listItem" && typeof node.checked === "boolean"
        ? `[${node.checked ? "x" : " "}] `
        : "";
    return checkbox + (node.children?.map(text).join(separator) ?? "");
  }

  const preview = text(parser.runSync(parser.parse(source), source) as PreviewNode)
    .replace(/\s+/g, " ")
    .trim();
  // The wire excerpt compacts whitespace before truncating. An opening code
  // fence can then absorb the entire excerpt as metadata, leaving no text node.
  return preview || plainTextFromMarkdown(source);
}
