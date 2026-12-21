import { useEffect, useRef, useState } from "react";
import type { ProjectFolderDraft } from "@ateam/client";
import type { ProjectOverview, ProjectRepository } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { CloseIcon, FolderOpenIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { useLocalPreview } from "@/features/local-preview/local-preview-context";
import { toast } from "@/lib/toast";

export function selectedProjectRepositories(draft: ProjectFolderDraft, keys: string[]) {
  return draft.repositories.flatMap(({ repository, key }) =>
    repository && keys.includes(key) ? [repository] : [],
  );
}

function canShare(repo: ProjectRepository, project?: ProjectOverview) {
  return !project || project.can_edit || project.brief.repositories?.some((r) => r.id === repo.id);
}

function initialSelection(draft: ProjectFolderDraft, project?: ProjectOverview) {
  const selected = new Set<string>();
  const existing = new Set(project?.brief.repositories?.map((r) => r.id));
  return draft.repositories.flatMap(({ repository, key }) => {
    if (!repository || !canShare(repository, project) || selected.has(repository.id)) return [];
    if (!existing.has(repository.id) && existing.size >= 16) return [];
    selected.add(repository.id);
    existing.add(repository.id);
    return [key];
  });
}

export function useWorkspacePicker(open: boolean, projectId?: string, project?: ProjectOverview) {
  const workbench = useLocalPreview()?.workbench;
  const [draft, setDraft] = useState<ProjectFolderDraft | null>(null);
  const [keys, setKeys] = useState<string[]>([]);
  const [agentAccess, setAgentAccess] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const request = useRef(0);
  const token = useRef<string | null>(null);
  const clear = () => {
    request.current++;
    if (token.current) workbench?.discardProjectFolder(token.current);
    token.current = null;
    setDraft(null);
    setChoosing(false);
    setAgentAccess(false);
    setKeys([]);
  };
  useEffect(() => {
    if (!open) {
      clear();
      return;
    }
    return () => {
      request.current++;
      if (token.current) workbench?.discardProjectFolder(token.current);
      token.current = null;
    };
  }, [open, projectId, workbench]);

  const choose = async () => {
    if (!workbench || choosing) return;
    const seq = ++request.current;
    setChoosing(true);
    try {
      const value = await workbench.chooseProjectFolder(projectId);
      if (!value) return;
      if (seq !== request.current) {
        workbench.discardProjectFolder(value.token);
        return;
      }
      token.current = value.token;
      setDraft(value);
      setAgentAccess(false);
      setKeys(initialSelection(value, project));
    } catch {
      if (request.current === seq) toast.error(t("workspaces.localFolderFailure"));
    } finally {
      if (request.current === seq) setChoosing(false);
    }
  };
  const selected = draft ? selectedProjectRepositories(draft, keys) : [];
  const repos = new Map(project?.brief.repositories?.map((repo) => [repo.id, repo]));
  for (const repo of selected) repos.set(repo.id, repo);
  const adopt = async (id: string) => {
    if (!draft || !workbench) return;
    try {
      await workbench.adoptProjectFolder(id, draft.token, keys, agentAccess);
    } finally {
      clear();
    }
  };
  return {
    available: !!workbench?.chooseProjectFolder,
    draft,
    keys,
    setKeys,
    agentAccess,
    setAgentAccess,
    choosing,
    choose,
    clear,
    adopt,
    project,
    repositories: [...repos.values()],
  };
}

export function AgentAccessOption({
  value,
  change,
  disabled,
}: {
  value: boolean;
  change(value: boolean): void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-start gap-2 text-xs text-text-secondary">
      <input
        type="checkbox"
        className="mt-0.5 shrink-0 accent-accent"
        disabled={disabled}
        checked={value}
        onChange={(e) => change(e.target.checked)}
      />
      {t("workspaces.localAgentAccess")}
    </label>
  );
}

export function LocalWorkspacePicker({
  picker,
}: {
  picker: ReturnType<typeof useWorkspacePicker>;
}) {
  if (!picker.available) return null;
  const { draft, project, keys, setKeys, choosing } = picker;
  return (
    <div className="grid min-w-0 gap-2" data-local-workspace-picker>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!project && <span className="project-label">{t("workspaces.localFolderOptional")}</span>}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={choosing}
          onClick={() => void picker.choose()}
        >
          <FolderOpenIcon className="size-3.5" />
          {choosing
            ? t("common.loading")
            : t(draft ? "workspaces.changeLocalFolder" : "workspaces.chooseLocalFolder")}
        </Button>
      </div>
      {draft && (
        <div className="grid min-w-0 gap-2 rounded-(--control-radius) border border-border-subtle bg-bg-base p-3 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <strong className="min-w-0 flex-1 truncate" title={draft.path} dir="auto">
              {draft.path}
            </strong>
            <span className="text-text-muted">
              {draft.repositories.length
                ? t("workspaces.localRepoCount", { count: draft.repositories.length })
                : t("workspaces.localDirectory")}
            </span>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-5"
              aria-label={t("workspaces.clearLocalFolder")}
              onClick={picker.clear}
            >
              <CloseIcon className="size-3.5" />
            </Button>
          </div>
          {draft.repositories.length > 0 && (
            <>
              <div className="text-text-muted">
                {t(
                  project && !project.can_edit
                    ? "workspaces.linkKnownRepos"
                    : "workspaces.shareLocalRepos",
                )}
              </div>
              <div className="grid max-h-36 gap-2 overflow-auto">
                {draft.repositories.map(({ key, name, branch, repository, changedFiles }) => {
                  const checked = keys.includes(key);
                  const enabled = !!repository && canShare(repository, project);
                  const duplicate =
                    !!repository && picker.repositories.some((r) => r.id === repository.id);
                  return (
                    <label key={key} className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        className="shrink-0 accent-accent"
                        disabled={
                          !enabled || (!checked && !duplicate && picker.repositories.length >= 16)
                        }
                        onChange={(e) => {
                          const siblings = draft.repositories
                            .filter((r) => r.repository?.id === repository?.id)
                            .map((r) => r.key);
                          const next = keys.filter((k) => !siblings.includes(k));
                          setKeys(e.target.checked ? [...next, key] : next);
                        }}
                      />
                      <span
                        className="min-w-0 flex-1 truncate"
                        title={repository?.url ?? repository?.root_commit ?? name}
                      >
                        {name}
                      </span>
                      {branch && (
                        <span className="max-w-[30%] truncate text-text-muted" title={branch}>
                          {branch}
                        </span>
                      )}
                      {!enabled && (
                        <span className="text-text-muted">{t("workspaces.localOnly")}</span>
                      )}
                      {changedFiles !== 0 && (
                        <span className="shrink-0 text-text-secondary">
                          {changedFiles === null
                            ? t("workspaces.localChangesUnknown")
                            : t("workspaces.localChanges", { count: changedFiles })}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </>
          )}
          {draft.truncated && (
            <span className="text-text-muted">{t("workspaces.localPartial")}</span>
          )}
          <AgentAccessOption value={picker.agentAccess} change={picker.setAgentAccess} />
        </div>
      )}
    </div>
  );
}
