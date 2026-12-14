import { useId, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  useAddWorkspaceMember,
  useWorkspaces,
  workspaceMemberListsOptions,
} from "@/features/workspaces/hooks";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { ArrowUpRightIcon, CheckIcon, FolderIcon, PlusIcon } from "@/icons";
import { describeApiError } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";
import { routes, useNav } from "@/router";

export function AgentProjects({ agentId, canEnroll }: { agentId: string; canEnroll: boolean }) {
  const [open, setOpen] = useState(false);
  const [attemptedIds, setAttemptedIds] = useState<ReadonlySet<string>>(new Set());
  const labelId = useId();
  const nav = useNav();
  const workspaces = useWorkspaces();
  const projects =
    workspaces.data?.filter((row) => row.archived_at === null && !isAgentSpace(row)) ?? [];
  const membership = useQueries({
    queries: projects.map(({ id }) => workspaceMemberListsOptions(id)),
  });
  const rows = projects.map((project, index) => {
    const roster = membership[index];
    return {
      project,
      joined:
        roster?.isSuccess === true && roster.data.agents.some((agent) => agent.id === agentId),
      canJoin: roster?.isSuccess === true && roster.data.viewerRole != null,
    };
  });
  const joined = rows.filter((row) => row.joined);
  const candidates = rows.filter((row) => canEnroll && !row.joined && row.canJoin);
  const pending = workspaces.isPending || membership.some((roster) => roster.isPending);
  const failed = workspaces.isError || membership.some((roster) => roster.isError);
  const retry = () => {
    if (workspaces.isError) void workspaces.refetch();
    for (const roster of membership) if (roster.isError) void roster.refetch();
  };
  const candidateIds = new Set(candidates.map(({ project }) => project.id));
  const dialogRows = rows.filter(
    ({ project }) => candidateIds.has(project.id) || attemptedIds.has(project.id),
  );

  return (
    <section aria-labelledby={labelId} data-agent-projects className="agent-profile-projects">
      <header className="flex min-h-7 items-center justify-between gap-2">
        <h3 id={labelId} className="text-sm font-semibold text-text-primary">
          {t("agentPage.agentProjects")}
        </h3>
        {canEnroll && (
          <Dialog
            open={open}
            onOpenChange={(next) => {
              if (!next) setAttemptedIds(new Set());
              setOpen(next);
            }}
          >
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm">
                <PlusIcon className="size-3.5" aria-hidden />
                {t("agentPage.joinAgentProject")}
              </Button>
            </DialogTrigger>
            <DialogContent aria-describedby={undefined}>
              <DialogHeader>
                <DialogTitle>{t("agentPage.joinAgentProject")}</DialogTitle>
              </DialogHeader>
              {pending && dialogRows.length === 0 ? (
                <p role="status" className="text-sm text-text-muted">
                  {t("common.loading")}
                </p>
              ) : failed && dialogRows.length === 0 ? (
                <Button variant="ghost" size="sm" onClick={retry}>
                  {t("common.retry")}
                </Button>
              ) : dialogRows.length === 0 ? (
                <p className="text-sm text-text-muted">{t("agentPage.noAgentProjects")}</p>
              ) : (
                <ul className="max-h-[55vh] space-y-1 overflow-auto">
                  {dialogRows.map(({ project, canJoin, joined: isMember }) => (
                    <ProjectJoinRow
                      key={project.id}
                      id={project.id}
                      name={project.name}
                      agentId={agentId}
                      joined={isMember}
                      allowed={canJoin}
                      onJoin={() => setAttemptedIds((current) => new Set([...current, project.id]))}
                    />
                  ))}
                </ul>
              )}
            </DialogContent>
          </Dialog>
        )}
      </header>

      {joined.length > 0 && (
        <ul className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {joined.map(({ project }) => (
            <li key={project.id} className="min-w-0 max-w-full">
              <button
                type="button"
                className="focus-outline flex min-h-8 max-w-full min-w-0 items-center gap-1.5 rounded-(--control-radius) px-1.5 text-start text-sm text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                onClick={() => nav.go(routes.project(project.id))}
              >
                <FolderIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />
                <span className="truncate" dir="auto">
                  {project.name}
                </span>
                <ArrowUpRightIcon className="size-3 shrink-0 text-text-muted" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {pending && joined.length === 0 ? (
        <p role="status" className="text-sm text-text-muted">
          {t("common.loading")}
        </p>
      ) : failed ? (
        <div role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
          <p>{t("agentPage.agentProjectsPartiallyLoaded")}</p>
          <Button variant="ghost" size="xs" onClick={retry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : joined.length === 0 ? (
        <p className="text-sm text-text-muted">{t("agentPage.noJoinedAgentProjects")}</p>
      ) : null}
    </section>
  );
}

function ProjectJoinRow({
  id,
  name,
  agentId,
  joined,
  allowed,
  onJoin,
}: {
  id: string;
  name: string;
  agentId: string;
  joined: boolean;
  allowed: boolean;
  onJoin: () => void;
}) {
  const enroll = useAddWorkspaceMember(id);
  const disabled = joined || !allowed || enroll.isPending || enroll.isSuccess;
  return (
    <li className="rounded-(--control-radius) p-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm" dir="auto">
          {name}
        </span>
        <Button
          variant={joined ? "ghost" : "neutral"}
          size="sm"
          tabIndex={joined ? -1 : undefined}
          aria-disabled={disabled}
          className={disabled && !joined ? "opacity-50" : undefined}
          aria-label={joined ? undefined : t("agentPage.addAgentToProject", { name })}
          onClick={() => {
            if (disabled) return;
            onJoin();
            enroll.mutate({ kind: "agent", agent_id: agentId });
          }}
        >
          {joined && <CheckIcon className="size-3.5" aria-hidden />}
          <span aria-live="polite">
            {joined
              ? t("agentPage.agentJoinedProject")
              : enroll.isPending
                ? t("common.loading")
                : t("agentPage.joinProject")}
          </span>
        </Button>
      </div>
      {enroll.isError && (
        <p role="alert" className="py-1 text-xs text-error">
          {describeApiError(enroll.error, {
            actionLabel: t("agentPage.joinProject"),
            fallbackMessage: t("agentPage.couldNotJoinProject"),
            backendUnreachableMessage: t("agentPage.cantReachTheBackend"),
          })}
        </p>
      )}
    </li>
  );
}
