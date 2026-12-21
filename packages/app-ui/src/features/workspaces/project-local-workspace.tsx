import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiPaths, ProjectOverviewSchema, type ProjectOverview } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { useLocalPreview } from "@/features/local-preview/local-preview-context";
import { WorkspaceTarget } from "@/features/local-preview/workspace-target";
import { FolderOpenIcon, TerminalIcon } from "@/icons";
import { api, ApiError } from "@/lib/api";
import { t } from "@/lib/i18n";
import {
  AgentAccessOption,
  LocalWorkspacePicker,
  useWorkspacePicker,
} from "./local-workspace-picker";
import "./project.css";

export function LocalWorkspaceSettings({ projectId }: { projectId: string }) {
  const enabled = !!useLocalPreview()?.workbench?.openProjectFolder;
  const project = useQuery({
    queryKey: ["workspaces", projectId, "project"],
    queryFn: async ({ signal }) =>
      ProjectOverviewSchema.parse(await api(apiPaths.project(projectId), { signal })),
    enabled,
    retry: false,
  });
  return enabled && project.data && !project.isError ? (
    <ProjectLocalWorkspace projectId={projectId} project={project.data} settings />
  ) : null;
}

export function ProjectLocalWorkspace({
  projectId,
  project,
  settings = false,
}: {
  projectId: string;
  project: ProjectOverview;
  settings?: boolean;
}) {
  const preview = useLocalPreview();
  const workbench = preview?.workbench;
  const active = preview?.projectId === projectId;
  const client = useQueryClient();
  const picker = useWorkspacePicker(true, projectId, project);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The settings menu can be opened on a project other than the active one.
  // Do not change the currently displayed directory just to edit that binding.
  const background = useQuery({
    queryKey: ["workspaces", projectId, "local-folder"],
    enabled:
      (settings || active) && (!active || !preview?.workspace) && !!workbench?.openProjectFolder,
    queryFn: async () => {
      return workbench!.projectFolderSummary(projectId);
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  if (!preview || !workbench?.openProjectFolder || project.archived_at !== null) return null;
  const workspace = active ? (preview.workspace ?? background.data) : background.data;
  const draft = picker.draft;
  const key = ["workspaces", projectId, "project"];
  const apply = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await operation();
      if (active) await preview.refreshWorkspace();
      else await background.refetch();
      void client.invalidateQueries({ queryKey: ["workspaces", projectId, "git-worktree"] });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(t(err.status === 409 ? "projects.conflict" : "projects.saveFailed"));
        void client.invalidateQueries({ queryKey: key, exact: true });
      } else setError(t("workspaces.localFolderFailure"));
    } finally {
      setBusy(false);
    }
  };
  const bind = async () => {
    if (
      project.can_edit &&
      picker.repositories.length > (project.brief.repositories?.length ?? 0)
    ) {
      const { goal, acceptance, links } = project.brief;
      const saved = ProjectOverviewSchema.parse(
        await api(apiPaths.project(projectId), {
          method: "PUT",
          body: JSON.stringify({
            brief: { goal, acceptance, links, repositories: picker.repositories },
            expected_revision: project.revision,
            expected_goal: project.revision === 0 ? goal : undefined,
          }),
        }),
      );
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, saved);
      void client.invalidateQueries({ queryKey: ["workspaces", "projects"], exact: true });
    }
    await picker.adopt(projectId);
  };
  return (
    <section className="project-card" data-project-local-workspace>
      <div className="project-card-head flex-wrap">
        <h2>{t("workspaces.localFolder")}</h2>
        {workspace && !draft && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void apply(() => workbench.forgetProjectFolder(projectId, workspace.id))}
          >
            {t("workspaces.unbindLocalFolder")}
          </Button>
        )}
      </div>
      <fieldset disabled={busy} className="grid min-w-0 gap-3">
        {workspace && !draft && (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span
                className="min-w-0 flex-1 truncate text-xs text-text-secondary"
                title={workspace.root}
              >
                {workspace.root}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={picker.choosing}
                onClick={() => void picker.choose()}
              >
                {t("workspaces.changeLocalFolder")}
              </Button>
            </div>
            {active && !!preview.workspace && !settings && (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <WorkspaceTarget preview={preview} />
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={(e) => preview.showTab("files", e.currentTarget)}
                >
                  <FolderOpenIcon className="size-3.5" />
                  {t("messages.workbenchFiles")}
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={(e) => preview.showTab("terminal", e.currentTarget)}
                >
                  <TerminalIcon className="size-3.5" />
                  {t("messages.workbenchTerminal")}
                </Button>
              </div>
            )}
            {(!active || preview.workspace) && (
              <AgentAccessOption
                value={workspace.agentAccess}
                change={(value) =>
                  void apply(() => workbench.allowProjectAgent(projectId, workspace.id, value))
                }
              />
            )}
          </>
        )}
        {(!workspace || draft) && <LocalWorkspacePicker picker={picker} />}
        {draft && (
          <div className="flex justify-end gap-2">
            <Button size="sm" type="button" variant="cancel" onClick={picker.clear}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={picker.choosing}
              onClick={() => void apply(bind)}
            >
              {t("workspaces.bindLocalFolder")}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="project-error">
            {error}
          </p>
        )}
      </fieldset>
    </section>
  );
}
