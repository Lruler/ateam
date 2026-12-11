import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GitBranchChange, ProjectGitCapability } from "@silverhand/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { t } from "@/lib/i18n";

function branchError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("git_switch_changes")) return t("projects.branchChangesConflict");
  if (message.includes("git_checkout_changed")) return t("projects.branchCheckoutChanged");
  if (message.includes("git_branch_occupied")) return t("projects.branchOccupiedError");
  if (message.includes("git_branch_exists")) return t("projects.branchExists");
  if (message.includes("git_branch_missing")) return t("projects.branchMissing");
  if (message.includes("git_invalid_branch")) return t("projects.branchInvalid");
  if (message.includes("git_switch_busy")) return t("projects.branchBusy");
  if (message.includes("git_access_changed")) return t("projects.editDenied");
  return t("projects.branchFailed");
}

export function ProjectBranchDialog({
  project,
  id,
  name,
  git,
  canEdit,
  onClose,
}: {
  project: string;
  id: string;
  name: string;
  git: ProjectGitCapability;
  canEdit: boolean;
  onClose: () => void;
}) {
  const field = useId();
  const [search, setSearch] = useState("");
  const branchName = search.trim();
  const cache = useQueryClient();
  const key = ["workspaces", project, "git-worktree", id];
  const branches = useQuery({
    queryKey: [...key, "branches"],
    queryFn: () => git.branches(project, id),
    staleTime: 0,
    retry: false,
  });
  const change = useMutation({
    mutationFn: (target: GitBranchChange["target"]) => {
      if (!canEdit || !branches.data) throw new Error("git_access_changed");
      return git.switchBranch(project, id, { checkout: branches.data.checkout, target });
    },
    // Even a failing post-checkout hook can leave Git on the new branch.
    onSettled: async (_result, error) => {
      await cache.invalidateQueries({ queryKey: key });
      if (!error) onClose();
    },
  });
  const data = branches.data;
  const current =
    data?.branch ?? t("projects.detachedHead", { sha: data?.head?.slice(0, 8) ?? "HEAD" });
  const filtered =
    data?.branches.filter((b) =>
      b.name.toLocaleLowerCase().includes(branchName.toLocaleLowerCase()),
    ) ?? [];
  const unavailable =
    change.isPending || branches.isFetching || branches.isError || !data || !canEdit;
  const exists =
    data?.branch === branchName ||
    data?.branches.some((b) => b.kind === "local" && b.name === branchName);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !change.isPending) onClose();
      }}
    >
      <DialogContent className="project-branch-dialog" aria-busy={change.isPending}>
        <DialogHeader>
          <DialogTitle>{t("projects.switchBranch")}</DialogTitle>
          <DialogDescription className="project-branch-description">
            {name}
            {data ? ` · ${current}` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="project-branch-input">
          <Label htmlFor={field}>{t("projects.branchName")}</Label>
          <Input
            id={field}
            autoFocus
            value={search}
            disabled={change.isPending}
            autoComplete="off"
            spellCheck={false}
            placeholder={t("projects.branchSearch")}
            onChange={(e) => {
              setSearch(e.target.value);
              change.reset();
            }}
          />
        </div>
        <div className="project-branch-list">
          {branches.isPending ? (
            <p>{t("common.loading")}</p>
          ) : branches.isError ? (
            <div className="project-branch-load-error">
              <p role="alert">{t("projects.branchLoadFailed")}</p>
              <Button
                size="sm"
                variant="outline"
                disabled={branches.isFetching}
                onClick={() => void branches.refetch()}
              >
                {t("projects.retry")}
              </Button>
            </div>
          ) : !filtered.length ? (
            <p>{t("projects.branchNoMatches")}</p>
          ) : (
            (["local", "remote"] as const).map((kind) => {
              const rows = filtered.filter((b) => b.kind === kind);
              return (
                rows.length > 0 && (
                  <div
                    key={kind}
                    role="group"
                    aria-label={t(
                      kind === "local" ? "projects.localBranches" : "projects.remoteBranches",
                    )}
                  >
                    <p className="project-branch-group-title">
                      {t(kind === "local" ? "projects.localBranches" : "projects.remoteBranches")}
                    </p>
                    {rows.map((b) => {
                      const active = b.kind === "local" && b.name === data?.branch;
                      return (
                        <button
                          key={b.ref}
                          type="button"
                          className="project-branch-row focus-outline"
                          title={b.name}
                          disabled={unavailable || active || b.occupied}
                          data-current={active || undefined}
                          onClick={() => change.mutate({ kind: b.kind, ref: b.ref })}
                        >
                          <span>{b.name}</span>
                          {active ? (
                            <small>{t("projects.branchCurrent")}</small>
                          ) : b.occupied ? (
                            <small>{t("projects.branchOccupied")}</small>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )
              );
            })
          )}
        </div>
        {change.isError && (
          <p role="alert" className="project-error">
            {branchError(change.error)}
          </p>
        )}
        <div className="project-branch-footer">
          <span title={current}>
            {data ? t("projects.branchCreateFrom", { branch: current }) : ""}
          </span>
          <Button
            disabled={unavailable || !branchName || !!exists}
            title={exists ? t("projects.branchExists") : undefined}
            onClick={() => change.mutate({ kind: "create", name: branchName })}
          >
            {change.isPending ? t("projects.branchSwitching") : t("projects.createSwitchBranch")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
