import { useState } from "react";
import { useMatch } from "react-router-dom";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { useQuery } from "@tanstack/react-query";
import { apiPaths, ProjectSummarySchema } from "@silverhand/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectIcon } from "@/components/project-icon";
import { PaneHeader, PaneShell } from "@/components/layout/pane-shell";
import { ChevronRightIcon, ClockIcon, FolderIcon, PlusIcon, SearchIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { api } from "@/lib/api";
import { routes, routePatterns, useNav } from "@/router";
import { CreateWorkspaceDialog } from "@/features/workspaces/create-workspace-dialog";
import { ProjectOverviewPage, projectDate } from "@/features/workspaces/project-overview";

export function ProjectsSection({ onJump }: { onJump: (target: MessageJumpTarget) => boolean }) {
  const detail = useMatch(routePatterns.project);
  return detail?.params.projectId ? (
    <ProjectOverviewPage
      key={detail.params.projectId}
      id={detail.params.projectId}
      onJump={onJump}
    />
  ) : (
    <ProjectList />
  );
}
function ProjectList() {
  const nav = useNav();
  const [create, setCreate] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"active" | "archived">("active");
  const projects = useQuery({
    queryKey: ["workspaces", "projects"],
    queryFn: async ({ signal }) =>
      ProjectSummarySchema.array().parse(await api(apiPaths.projects, { signal })),
    refetchInterval: 15000,
    retry: false,
  });
  const rows = projects.data ?? [];
  const group = (p: (typeof rows)[number]) => (p.archived_at != null ? "archived" : "active");
  const term = search.trim().toLocaleLowerCase();
  const visible = rows.filter(
    (p) => group(p) === filter && (p.name + " " + p.goal).toLocaleLowerCase().includes(term),
  );
  return (
    <PaneShell className="project-catalog">
      <PaneHeader title={t("projects.section")} icon={<FolderIcon className="size-4" />} />
      <div data-scroll-root className="project-scroll">
        <div className="project-page-body">
          <header className="project-heading">
            <h1>{t("projects.allProjects")}</h1>
            <Button variant="primary" onClick={() => setCreate(true)}>
              <PlusIcon className="size-4" />
              {t("workspaces.newProject")}
            </Button>
          </header>
          <div className="project-list-tools">
            <div role="group" aria-label={t("projects.filter")} className="project-list-filters">
              {(["active", "archived"] as const).map((f) => (
                <button
                  type="button"
                  key={f}
                  className="focus-outline"
                  aria-pressed={f === filter}
                  onClick={() => setFilter(f)}
                >
                  {t(`projects.filter_${f}`)}{" "}
                  <span>{rows.filter((p) => group(p) === f).length}</span>
                </button>
              ))}
            </div>
            <label className="project-search">
              <SearchIcon className="size-4" aria-hidden />
              <Input
                type="search"
                aria-label={t("projects.searchProjects")}
                placeholder={t("projects.searchProjects")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </div>
          {projects.isPending ? (
            <p className="project-load">{t("projects.loading")}</p>
          ) : projects.isError ? (
            <div className="project-load" role="alert">
              {t("projects.listError")}
              <Button variant="outline" size="sm" onClick={() => void projects.refetch()}>
                {t("projects.retry")}
              </Button>
            </div>
          ) : visible.length ? (
            <div className="project-directory">
              <div className="project-directory-labels" aria-hidden="true">
                <span>{t("projects.projectName")}</span>
                <span>{t("projects.goal")}</span>
                <span>{t("projects.lastUpdate")}</span>
              </div>
              <ul className="project-catalog-grid" aria-label={t("projects.allProjects")}>
                {visible.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="focus-outline"
                      onClick={() => nav.go(routes.project(p.id))}
                    >
                      <span className="project-entry-heading">
                        <ProjectIcon />
                        <strong dir="auto">{p.name}</strong>
                      </span>
                      <span className="project-entry-goal" dir="auto">
                        {p.goal}
                      </span>
                      <span className="project-entry-footer">
                        <ClockIcon className="size-3.5" aria-hidden />
                        <time dateTime={new Date(p.updated_at).toISOString()}>
                          {projectDate(p.updated_at)}
                        </time>
                        <ChevronRightIcon className="size-4" aria-hidden />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="project-list-empty">
              <FolderIcon size={26} aria-hidden />
              <p>{term ? t("projects.noMatches") : t("projects.emptyGroup")}</p>
            </div>
          )}
        </div>
      </div>
      {create && (
        <CreateWorkspaceDialog
          open
          withRequirementGoal
          onOpenChange={setCreate}
          onCreated={({ workspaceId }) => nav.go(routes.project(workspaceId))}
        />
      )}
    </PaneShell>
  );
}
