export type DelegationLine = { agent_id: string; title: string };
export const MAX_DELEGATES = 12;
export const cleanTitle = (text: string) => text.trim().replace(/\s+/gu, " ");
/** A refetch can change membership or return a task that another dispatcher already
 * created. Only visible, still-assignable rows may enter a new request. */
export function draftLines(
  draft: Readonly<Record<string, string>>,
  eligible: ReadonlySet<string>,
): DelegationLine[] {
  return Object.entries(draft)
    .filter(([id]) => eligible.has(id))
    .map(([agent_id, text]) => ({ agent_id, title: cleanTitle(text) }));
}
export function canDispatch(lines: DelegationLine[], members: ReadonlySet<string>) {
  return (
    lines.length > 0 &&
    lines.length <= MAX_DELEGATES &&
    new Set(lines.map((l) => l.agent_id)).size === lines.length &&
    lines.every(
      (l) =>
        members.has(l.agent_id) &&
        cleanTitle(l.title).length > 0 &&
        cleanTitle(l.title).length <= 200,
    )
  );
}
