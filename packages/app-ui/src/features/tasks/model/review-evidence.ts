type Artifact = { kind: "file" | "commit"; title: string; fingerprint: string; at: number };
type Evidence = {
  text: string;
  state: "record" | "claimed" | "missing";
  change: "omitted" | "new" | "updated" | "same" | null;
  artifact?: Artifact;
};

// Only structured Markdown checklist entries are claims. Free text and code examples
// remain verbatim in the report. Neither a claim nor a recorded file proves a pass.
function checks(body: string) {
  const items = new Map<string, boolean>();
  let fence = "";
  for (const row of body.split(/\r?\n/u)) {
    const code = row.trimStart().match(/^(`{3,}|~{3,})/u)?.[1];
    if (code) {
      if (!fence) fence = code;
      else if (code.startsWith(fence)) fence = "";
      continue;
    }
    if (fence) continue;
    const match = row.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/u);
    if (!match) continue;
    const text = match[2]!.trim();
    if (text) items.set(text, match[1] !== " " && items.get(text) !== false);
  }
  return items;
}
export function reviewEvidence(
  body: string,
  previous: string | undefined,
  records: Artifact[],
): Evidence[] {
  const old = checks(previous ?? "");
  const current = checks(body);
  const rows: Evidence[] = Array.from(current, ([text, done]) => ({
    text,
    state: done ? "claimed" : "missing",
    change:
      previous === undefined
        ? null
        : !old.has(text)
          ? "new"
          : old.get(text) === done
            ? "same"
            : "updated",
  }));
  for (const [text, done] of old) {
    if (!done && !current.has(text)) rows.push({ text, state: "missing", change: "omitted" });
  }
  for (const artifact of records)
    rows.push({ text: artifact.title, state: "record", change: null, artifact });
  return rows;
}
