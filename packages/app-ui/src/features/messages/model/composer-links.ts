import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { ADDRESSABLE_ID_PATTERN, parseLocator } from "@silverhand/shared";

// The same Markdown dialect as messages: code, images and escaped syntax must
// not acquire link affordances just because their source contains a URL.
const parser = unified().use(remarkParse).use(remarkGfm);
type ScanNode = {
  type: string;
  url?: string;
  identifier?: string;
  children?: ScanNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
export type ComposerLinkRange = { start: number; end: number; kind: "link" | "channel" };

export function findComposerLinks(source: string): ComposerLinkRange[] {
  if (!/(?:https?:|mailto:|www\.|<silverhand:|<maestro:|#conv:)/i.test(source)) return [];
  const tree: ScanNode = parser.parse(source);
  const offset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const definitions = new Map<string, string>();
  const collect = [tree];
  while (collect.length) {
    const node = collect.pop()!;
    if (node.type === "definition" && node.identifier && node.url)
      definitions.set(node.identifier, node.url);
    if (node.children) collect.push(...node.children);
  }
  const result: ComposerLinkRange[] = [];
  const stack = [tree];
  while (stack.length) {
    const node = stack.pop()!;
    if (["code", "inlineCode", "image", "imageReference", "definition", "html"].includes(node.type))
      continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === "link" || node.type === "linkReference") {
      const url = node.url ?? definitions.get(node.identifier ?? "");
      if (start === undefined || end === undefined || !url) continue;
      const range = { start: start + offset, end: end + offset };
      if (/^(?:https?:\/\/|mailto:)/i.test(url)) result.push({ ...range, kind: "link" });
      else if (
        source.slice(range.start, range.end) === `<${url}>` &&
        parseLocator(url)?.kind === "channel"
      )
        result.push({ ...range, kind: "channel" });
      continue;
    }
    if (node.type === "text" && start !== undefined && end !== undefined) {
      const text = source.slice(start + offset, end + offset);
      const refs = new RegExp(
        `(?<![\\w/\\\\])#conv:(${ADDRESSABLE_ID_PATTERN})(?![A-Za-z0-9_-])`,
        "g",
      );
      for (const match of text.matchAll(refs))
        result.push({
          start: start + offset + match.index!,
          end: start + offset + match.index! + match[0].length,
          kind: "channel",
        });
    }
    if (node.children)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return result;
}
