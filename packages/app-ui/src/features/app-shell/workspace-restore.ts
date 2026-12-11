export function pickWorkspaceToRestore(
  workspaces: readonly { id: string }[],
  rememberedId: string | null,
): string | null {
  if (workspaces.length === 0) return null;
  if (rememberedId && workspaces.some((w) => w.id === rememberedId)) {
    return rememberedId;
  }
  return workspaces[0]!.id;
}

/** A desktop project launch may resume a project group. Personal agent spaces
 * and archived projects remain available through their explicit links. */
export function pickProjectForLaunch(
  workspaces: readonly { id: string; owner_agent_id: string | null; archived_at: number | null }[],
  rememberedId: string | null,
) {
  return pickWorkspaceToRestore(
    workspaces.filter((w) => !w.owner_agent_id && w.archived_at == null),
    rememberedId,
  );
}
