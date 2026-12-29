export type DelegationLine = {
  step_id?: string;
  independent_review?: boolean;
  agent_id: string;
  title: string;
  depends_on?: string[];
};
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
    validDependencies(lines) &&
    lines.length > 0 &&
    lines.length <= MAX_DELEGATES &&
    new Set(lines.map((l) => l.step_id ?? l.agent_id)).size === lines.length &&
    lines.every(
      (l) =>
        members.has(l.agent_id) &&
        cleanTitle(l.title).length > 0 &&
        cleanTitle(l.title).length <= 200,
    )
  );
}

const identity = (step: DelegationLine) => step.step_id ?? step.agent_id;

/** The exact chain that would be closed by making 'to' wait for 'from'. */
export function dependencyPath(lines: DelegationLine[], from: string, to: string): string[] | null {
  const pending = [[from]],
    seen = new Set([from]);
  for (const path of pending) {
    const id = path[path.length - 1]!;
    if (id === to) return path;
    for (const next of lines.find((l) => identity(l) === id)?.depends_on ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push([...path, next]);
      }
    }
  }
  return null;
}

export function dependencyIssue(lines: DelegationLine[]) {
  const ids = new Map(lines.map((l) => [identity(l), l]));
  for (const [index, line] of lines.entries()) {
    const deps = line.depends_on ?? [];
    if (
      ids.size !== lines.length ||
      !!line.step_id !== !!lines[0]?.step_id ||
      (line.step_id !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(line.step_id)) ||
      new Set(deps).size !== deps.length ||
      deps.some((id) => !ids.has(id))
    )
      return { kind: "invalid", index } as const;
    for (const id of deps) {
      const path = dependencyPath(lines, id, identity(line));
      if (path) return { kind: "cycle", index, path: [identity(line), ...path] } as const;
    }
    if (
      line.independent_review &&
      (!deps.length || deps.some((id) => ids.get(id)?.agent_id === line.agent_id))
    )
      return { kind: "review", index } as const;
  }
  return null;
}
export function validDependencies(lines: DelegationLine[]) {
  return dependencyIssue(lines) === null;
}
