import { isLoopbackHost, type TurnContext } from "@ateam/shared";
import { findComposerLinks } from "@/features/messages/model/composer-links";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";

export type TurnInput = TurnContext["inputs"][number];
type Handoff = TurnInput["handoffs"][number];
type Reference = { href: string; host: string; label?: string };
export type ExcerptPart = string | Reference;
type Origin = { input: TurnInput; handoff?: Handoff };
type ExternalLink = Reference & { origins: Origin[] };

// GFM can swallow “，再看[标题]” into a bare URL, losing the following link.
// Reparse only affected excerpts. Spaces preserve the original UTF-16 offsets
// and leave explicitly delimited destinations and code blocks untouched.
function excerptLinks(excerpt: string) {
  const links = findComposerLinks(excerpt);
  let scan = excerpt;
  for (const { kind, start, end } of links) {
    if (kind !== "link") continue;
    const raw = excerpt.slice(start, end);
    if (!/^(?:https?:\/\/|www\.)/i.test(raw)) continue;
    const cleaned = raw.replace(/[，。！？；、：）】》」』]/g, " ");
    if (cleaned !== raw) scan = scan.slice(0, start) + cleaned + scan.slice(end);
  }
  return scan === excerpt ? links : findComposerLinks(scan);
}

// Only scan authorized excerpts. A URL in a delivery is evidence of a reference,
// never evidence that the agent fetched it or saw the destination's contents.
function splitExcerpt(origin: Origin, links: Map<string, ExternalLink>): ExcerptPart[] {
  const { excerpt, truncated } = origin.handoff ?? origin.input;
  const edits: { start: number; end: number; link?: Reference }[] = [];
  for (const range of excerptLinks(excerpt)) {
    if (range.kind !== "link" || !/^https?:\/\//i.test(range.href)) continue;
    const { start, end, href } = range;
    const bare = excerpt[start] !== "[" && excerpt[start] !== "<";
    if (truncated && ((bare && end === excerpt.length) || range.definition?.end === excerpt.length))
      continue;
    if (/[\s\\]/.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    if (url.username || url.password || isLoopbackHost(url.hostname)) continue;
    const ref = {
      href: url.href,
      host: url.host,
      label: range.label && plainTextFromMarkdown(range.label).trim(),
    };
    const known = links.get(ref.href);
    if (!known) links.set(ref.href, { ...ref, origins: [origin] });
    else {
      if (!known.origins.includes(origin)) known.origins.push(origin);
      if (!known.label) known.label = ref.label;
    }
    edits.push({ start, end, link: ref });
    if (range.definition) edits.push(range.definition);
  }
  const parts: ExcerptPart[] = [];
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (edit.start < cursor) continue;
    if (edit.start > cursor) parts.push(excerpt.slice(cursor, edit.start));
    if (edit.link) parts.push(edit.link);
    cursor = edit.end;
  }
  if (cursor < excerpt.length) parts.push(excerpt.slice(cursor));
  if (truncated) parts.push("…");
  return parts;
}

export function turnSources(inputs: TurnInput[]) {
  const links = new Map<string, ExternalLink>();
  const messages = inputs.map((input) => ({ input, parts: splitExcerpt({ input }, links) }));
  const handoffs = inputs.flatMap((input) =>
    input.handoffs.map((handoff) => ({
      input,
      handoff,
      parts: splitExcerpt({ input, handoff }, links),
    })),
  );
  const files = inputs.flatMap((input) => input.attachments.map((name) => ({ input, name })));
  return { messages, handoffs, files, links: [...links.values()] };
}

type Call = NonNullable<TurnContext["calls"]>[number];
export type Outcome = NonNullable<Call["outcome"]> | "unknown" | "countOnly";

export function turnResults({ tools, calls }: Pick<TurnContext, "tools" | "calls">) {
  const byName = new Map<string, Call[]>();
  for (const call of calls ?? []) {
    const group = byName.get(call.name);
    if (group) group.push(call);
    else byName.set(call.name, [call]);
  }
  const counts: Record<Outcome, number> = {
    success: 0,
    failed: 0,
    cancelled: 0,
    completed: 0,
    unknown: 0,
    countOnly: 0,
  };
  let total = 0;
  const groups = tools.map(({ name, count }) => {
    // Older responses have only a count. Never synthesize missing outcomes,
    // or include an unmatched detail in a different tool's result count.
    const details = (byName.get(name) ?? []).slice(0, count);
    const countOnly = count - details.length;
    total += count;
    counts.countOnly += countOnly;
    for (const call of details) counts[call.outcome ?? "unknown"]++;
    return { name, calls: details, countOnly };
  });
  return { total, recorded: total - counts.unknown - counts.countOnly, counts, groups };
}
