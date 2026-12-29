import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { ADDRESSABLE_ID_PATTERN, parseLocator } from "@ateam/shared";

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
type Range = { start: number; end: number };
export type ComposerLinkRange = Range &
  ({ kind: "channel" } | { kind: "link"; href: string; label?: string; definition?: Range });

export function findComposerLinks(source: string): ComposerLinkRange[] {
  if (!/(?:https?:|mailto:|www\.|<ateam:|#conv:)/i.test(source)) return [];
  const tree: ScanNode = parser.parse(source);
  const offset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const definitions = new Map<string, ScanNode>();
  const collect = [tree];
  while (collect.length) {
    const node = collect.pop()!;
    if (node.type === "definition" && node.identifier && node.url)
      definitions.set(node.identifier, node);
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
      const definition = node.identifier ? definitions.get(node.identifier) : undefined;
      const url = node.url ?? definition?.url;
      if (start === undefined || end === undefined || !url) continue;
      const range = { start: start + offset, end: end + offset };
      if (/^(?:https?:\/\/|mailto:)/i.test(url)) {
        const labelEnd = node.children?.at(-1)?.position?.end.offset;
        const defStart = definition?.position?.start.offset;
        const defEnd = definition?.position?.end.offset;
        result.push({
          ...range,
          kind: "link",
          href: url,
          label:
            source[range.start] === "[" && labelEnd !== undefined
              ? source.slice(range.start + 1, labelEnd + offset)
              : undefined,
          definition:
            defStart !== undefined && defEnd !== undefined
              ? { start: defStart + offset, end: defEnd + offset }
              : undefined,
        });
      } else if (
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
