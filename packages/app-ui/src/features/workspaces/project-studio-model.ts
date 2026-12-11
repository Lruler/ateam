import type { ProjectSummary } from "@silverhand/shared";

export function activeProjects(projects: readonly ProjectSummary[]) {
  return projects
    .filter((p) => p.archived_at === null)
    .sort((a, b) => b.updated_at - a.updated_at || a.id.localeCompare(b.id));
}

export function joinedProjectChats<
  T extends {
    workspace_id: string | null;
    placement_kind: string;
    archived_at: number | null;
    is_member?: boolean;
  },
>(projectId: string, channels: readonly T[]) {
  return channels.filter(
    (c) =>
      c.workspace_id === projectId &&
      c.placement_kind === "workspace" &&
      c.archived_at === null &&
      c.is_member === true,
  );
}
