import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectRepository } from "@silverhand/shared";
import type { GitWorktreeFile } from "@silverhand/client";
import { Button } from "@/components/ui/button";
import { PlusIcon, RefreshIcon } from "@/icons";
import { getPlatform } from "@/platform";
import { t } from "@/lib/i18n";
import { ProjectDiff, ProjectFiles } from "./project-file-diff";
import { ProjectBranchDialog } from "./project-branch-dialog";

export function gitError(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  if (text.includes("git_choose_root")) return t("projects.gitRoot");
  if (text.includes("git_access_changed")) return t("projects.editDenied");
  if (text.includes("git_wrong_repo")) return t("projects.gitWrongRepo");
  if (text.includes("git_empty")) return t("projects.gitEmpty");
  if (text.includes("git_not_repo")) return t("projects.gitNotRepo");
  if (text.includes("git_too_large")) return t("projects.gitLarge");
  if (text.includes("git_missing")) return t("projects.gitMissing");
  return t("projects.gitFailure");
}
function changeGroup(area: GitWorktreeFile["area"]) {
  return t(
    area === "staged"
      ? "projects.stagedChanges"
      : area === "conflict"
        ? "projects.mergeChanges"
        : "projects.worktreeChanges",
  );
}
function GitFile({ project, id, file }: { project: string; id: string; file: GitWorktreeFile }) {
  const git = getPlatform().projectGit!;
  const result = useQuery({
    queryKey: ["workspaces", project, "git-worktree", id, "patch", file.key],
    queryFn: () => git.patch(project, id, file.key),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 5000,
    retry: false,
  });
  const data = result.data;
  return (
    <ProjectDiff
      path={file.path}
      caption={[changeGroup(file.area), file.oldPath ? `${file.oldPath} → ${file.path}` : ""]
        .filter(Boolean)
        .join(" · ")}
      source={!result.isError && data?.kind === "patch" ? { patch: data.text } : undefined}
      fallback={
        result.isError ? (
          <span role="alert">{gitError(result.error)}</span>
        ) : result.isPending ? (
          t("common.loading")
        ) : (
          t(
            data?.kind === "binary"
              ? "projects.binaryFile"
              : data?.kind === "large"
                ? "projects.gitLarge"
                : data?.kind === "encoding"
                  ? "projects.gitEncoding"
                  : "projects.noTextDiff",
          )
        )
      }
    />
  );
}
function RepositoryWorktree({
  project,
  repo,
  canEdit,
  busy,
  selectedPath,
  selectPath,
  onRemove,
}: {
  project: string;
  repo: ProjectRepository;
  canEdit: boolean;
  busy: boolean;
  selectedPath?: string;
  selectPath: (key: string) => void;
  onRemove: () => void;
}) {
  const platformGit = getPlatform().projectGit;
  const git = typeof platformGit?.worktree === "function" ? platformGit : undefined;
  const [branchPicker, setBranchPicker] = useState(false);
  const canSwitch = typeof git?.branches === "function" && typeof git?.switchBranch === "function";
  const client = useQueryClient();
  const key = ["workspaces", project, "git-worktree", repo.id];
  const worktree = useQuery({
    queryKey: [...key, "status"],
    queryFn: () => git!.worktree(project, repo.id),
    enabled: !!git,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 5000,
    retry: false,
  });
  const attach = useMutation({
    mutationFn: () => git!.choose(project, repo),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const data = worktree.data;
  const file = data?.files.find((f) => f.key === selectedPath) ?? data?.files[0];
  return (
    <>
      <div className="project-repo-meta">
        {data && (
          <>
            <span className="project-worktree-branch">
              <span>{t("projects.currentBranch")}</span>
              {canEdit ? (
                <button
                  type="button"
                  className="project-branch-trigger focus-outline"
                  disabled={busy || !canSwitch}
                  title={canSwitch ? t("projects.switchBranch") : t("projects.branchRestart")}
                  aria-label={t("projects.switchNamedBranch", { branch: data.branch ?? "HEAD" })}
                  onClick={() => setBranchPicker(true)}
                >
                  <strong>
                    {data.branch ??
                      t("projects.detachedHead", { sha: data.head?.slice(0, 8) ?? "HEAD" })}
                  </strong>
                  <span>{t("projects.switchBranchAction")}</span>
                </button>
              ) : (
                <strong>
                  {data.branch ??
                    t("projects.detachedHead", { sha: data.head?.slice(0, 8) ?? "HEAD" })}
                </strong>
              )}
            </span>
            <span className="project-worktree-root" title={data.root}>
              {data.root}
            </span>
          </>
        )}
        <div className="project-worktree-actions">
          {git && (
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("projects.refreshWorktree")}
              title={t("projects.refreshWorktree")}
              disabled={worktree.isFetching}
              onClick={() => void client.invalidateQueries({ queryKey: key })}
            >
              <RefreshIcon className="size-3.5" />
            </Button>
          )}
          {canEdit && (
            <button type="button" className="focus-outline" disabled={busy} onClick={onRemove}>
              {t("projects.unbindRepo")}
            </button>
          )}
        </div>
      </div>
      {!git ? (
        <p className="project-muted">
          {t(platformGit ? "projects.gitRestart" : "projects.gitDesktop")}
        </p>
      ) : worktree.isPending ? (
        <p>{t("common.loading")}</p>
      ) : worktree.isError || !data ? (
        <div className="project-git-connect">
          <span role={worktree.isError ? "alert" : undefined}>
            {worktree.isError ? gitError(worktree.error) : t("projects.attachClone")}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={attach.isPending || busy}
            onClick={() => attach.mutate()}
          >
            {t("projects.chooseClone")}
          </Button>
          {attach.isError && <span role="alert">{gitError(attach.error)}</span>}
        </div>
      ) : !file ? (
        <p className="project-diff-empty">{t("projects.cleanWorktree")}</p>
      ) : (
        <ProjectFiles
          files={data.files.map((f) => ({ ...f, group: changeGroup(f.area) }))}
          selected={file.key}
          select={selectPath}
        >
          <GitFile project={project} id={repo.id} file={file} />
        </ProjectFiles>
      )}
      {branchPicker && canSwitch && git && (
        <ProjectBranchDialog
          project={project}
          id={repo.id}
          name={repo.name}
          git={git}
          canEdit={canEdit && !busy}
          onClose={() => setBranchPicker(false)}
        />
      )}
    </>
  );
}

export function ProjectRepositories({
  project,
  repos,
  canEdit,
  save,
}: {
  project: string;
  repos: ProjectRepository[];
  canEdit: boolean;
  save: (next: ProjectRepository[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, string>>({});
  const repo = repos.find((r) => r.id === selected) ?? repos[0],
    git = getPlatform().projectGit;
  const cache = useQueryClient();
  const bind = useMutation({
    mutationFn: async () => {
      const chosen = await git!.choose(project);
      if (!chosen) return;
      const existing = repos.find((r) =>
        chosen.url ? r.url === chosen.url : r.root_commit === chosen.root_commit,
      );
      if (existing) {
        setSelected(existing.id);
        void cache.invalidateQueries({
          queryKey: ["workspaces", project, "git-worktree", existing.id],
        });
        return;
      }
      await save([...repos, chosen]);
      setSelected(chosen.id);
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      await save(repos.filter((r) => r.id !== id));
      setSelected((current) => (current === id ? null : current));
      setViews((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      await git?.forget(project, id);
      cache.removeQueries({
        predicate: (q) =>
          q.queryKey[0] === "workspaces" &&
          q.queryKey[1] === project &&
          String(q.queryKey[2]).startsWith("git-") &&
          q.queryKey[3] === id,
      });
    },
  });
  return (
    <section className="project-card project-git-workspace" aria-label={t("projects.gitCompare")}>
      <div className="project-card-head">
        <h2>
          {t("projects.repositories")}
          <span className="project-repo-count">{repos.length}</span>
        </h2>
        {canEdit && git && (
          <Button
            size="sm"
            variant="neutral"
            disabled={bind.isPending || remove.isPending || repos.length >= 16}
            title={repos.length >= 16 ? t("projects.repoLimit") : undefined}
            onClick={() => bind.mutate()}
          >
            <PlusIcon className="size-3.5" aria-hidden />
            {t("projects.bindRepo")}
          </Button>
        )}
      </div>
      {repos.length > 0 && (
        <div className="project-repo-list" role="group" aria-label={t("projects.repositories")}>
          {repos.map((r) => (
            <button
              type="button"
              key={r.id}
              title={r.url ?? r.name}
              aria-pressed={repo?.id === r.id}
              className="focus-outline"
              onClick={() => setSelected(r.id)}
            >
              {r.name}
            </button>
          ))}
        </div>
      )}
      {bind.isError && (
        <p role="alert" className="project-error">
          {gitError(bind.error)}
        </p>
      )}
      {remove.isError && (
        <p role="alert" className="project-error">
          {t("projects.saveFailed")}
        </p>
      )}
      {repo ? (
        <RepositoryWorktree
          key={repo.id}
          project={project}
          repo={repo}
          canEdit={canEdit}
          busy={bind.isPending || remove.isPending}
          selectedPath={views[repo.id]}
          selectPath={(key) => setViews((current) => ({ ...current, [repo.id]: key }))}
          onRemove={() => remove.mutate(repo.id)}
        />
      ) : (
        <p className="project-muted">{t(git ? "projects.noBoundRepo" : "projects.gitDesktop")}</p>
      )}
    </section>
  );
}
