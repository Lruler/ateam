import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  ProjectOverviewSchema,
  type ProjectBrief,
  type ProjectOverview,
  type ProjectLink,
} from "@ateam/shared";
import { PaneHeader, PaneShell } from "@/components/layout/pane-shell";
import { useCompactLayout } from "@/navigation/layout";
import { ProjectIcon } from "@/components/project-icon";
import { Button } from "@/components/ui/button";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ActivityIcon,
  ChevronLeftIcon,
  DocumentIcon,
  EditIcon,
  FolderIcon,
  LinkIcon,
  OpenExternalIcon,
  PlusIcon,
  SettingsIcon,
} from "@/icons";
import { ApiError, api } from "@/lib/api";
import { localeTag, t } from "@/lib/i18n";
import { getPlatform } from "@/platform";
import { routes, useNav } from "@/router";
import {
  MagicMark,
  MagicMoment,
  playMagicMoment,
} from "@/features/tasks/message-delegation/magic-moment";
import { scopedStudioUrl } from "@/navigation/project-studio";
import { BriefFields, LinkFields, validateBrief } from "./project-form";
import { ProjectDeliveriesView, ProjectTools } from "./project-deliveries";
import { ProjectLocalWorkspace } from "./project-local-workspace";
import { copy, newTaskUrl } from "./delivery-model";
import { ProjectTeamBoard } from "./project-team-board";
import { ChannelIcon } from "@/components/channel-icon";
import { ProjectChannels } from "./project-channels";
import { WorkspaceSettingsDialog } from "./workspace-settings-dialog";
import { workspaceCapabilities } from "./workspace-capabilities";
import "./project.css";

export function projectDate(time: number, withTime = false) {
  return new Intl.DateTimeFormat(localeTag, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(withTime ? ({ hour: "2-digit", minute: "2-digit" } as const) : {}),
  }).format(time);
}
function failureMessage(err: unknown) {
  if (err instanceof ApiError) {
    if (err.status === 409)
      return err.body.includes("project_archived")
        ? t("projects.archived")
        : t("projects.conflict");
    if (err.status === 403) return t("projects.editDenied");
    if (err.status === 404) return t("projects.unavailable");
  }
  return t("projects.saveFailed");
}
type Editor = { kind: "brief" } | { kind: "link"; url: string | null };
const blankLink = (): ProjectLink => ({ kind: "other", title: "", url: "" });
function ProjectEditor({
  mode,
  initial,
  latest,
  pending,
  error,
  save,
  close,
  refresh,
}: {
  mode: Editor;
  initial: ProjectOverview;
  latest: ProjectOverview;
  pending: boolean;
  error: string | null;
  save: (brief: ProjectBrief, revision: number, expectedGoal: string) => Promise<void>;
  close: () => void;
  refresh: () => Promise<ProjectOverview | undefined>;
}) {
  const [base, setBase] = useState(initial);
  const [brief, setBrief] = useState(initial.brief);
  const linkIn = (source: ProjectOverview) =>
    mode.kind === "link" ? source.brief.links.find((l) => l.url === mode.url) : undefined;
  const [link, setLink] = useState<ProjectLink>(() => linkIn(initial) ?? blankLink());
  const [invalid, setInvalid] = useState<string | null>(null);
  const stale =
    latest.revision !== base.revision ||
    (base.revision === 0 && latest.brief.goal !== base.brief.goal);
  const isExistingLink = mode.kind === "link" && mode.url !== null;
  const title =
    mode.kind === "brief"
      ? t("projects.edit")
      : isExistingLink
        ? t("projects.editLink")
        : t("projects.addLink");
  const loadLatest = async () => {
    const next = await refresh();
    if (!next) return;
    if (isExistingLink && !linkIn(next)) {
      close();
      return;
    }
    setBase(next);
    setBrief(next.brief);
    setLink(linkIn(next) ?? blankLink());
    setInvalid(null);
  };
  const commit = async (remove = false) => {
    if (pending || stale || !latest.can_edit) return;
    let next = brief;
    if (mode.kind === "link") {
      const links =
        mode.url === null
          ? [...base.brief.links, link]
          : base.brief.links.flatMap((it) => (it.url !== mode.url ? [it] : remove ? [] : [link]));
      next = { ...base.brief, links };
    }
    const parsed = validateBrief(next, base.brief);
    if ("error" in parsed) {
      setInvalid(parsed.error);
      return;
    }
    setInvalid(null);
    try {
      await save(parsed.brief, base.revision, base.brief.goal);
      close();
    } catch {
      /* The parent presents the error; keep unsaved fields. */
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void commit();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent aria-describedby={undefined} className="project-dialog project-edit-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="project-form">
          <fieldset className="project-form-body" disabled={pending}>
            {mode.kind === "brief" ? (
              <BriefFields value={brief} change={setBrief} />
            ) : (
              <LinkFields value={link} change={setLink} />
            )}
          </fieldset>
          <div className="project-form-footer">
            {(invalid || error || stale) && (
              <div role="alert" className="project-error">
                {invalid || error || t("projects.conflict")}
              </div>
            )}
            {isExistingLink && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="mr-auto text-error"
                disabled={pending || stale || !latest.can_edit}
                onClick={() => void commit(true)}
              >
                {t("projects.unlink")}
              </Button>
            )}
            {stale && (
              <Button type="button" variant="outline" onClick={() => void loadLatest()}>
                {t("projects.reload")}
              </Button>
            )}
            <Button type="button" variant="cancel" disabled={pending} onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={pending || stale || !latest.can_edit}>
              {pending ? t("projects.saving") : t("projects.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectOverviewPage({
  id,
  onJump,
}: {
  id: string;
  onJump: (target: MessageJumpTarget) => boolean;
}) {
  const nav = useNav(),
    client = useQueryClient();
  const key = ["workspaces", id, "project"] as const;
  const project = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      ProjectOverviewSchema.parse(await api(apiPaths.project(id), { signal })),
    refetchInterval: 15000,
    retry: false,
  });
  const data = project.data;
  const denied =
    project.error instanceof ApiError && [401, 403, 404].includes(project.error.status);
  const [edit, setEdit] = useState<{ mode: Editor; source: ProjectOverview } | null>(null);
  const [params, setParams] = useSearchParams();
  const view = params.get("view");
  const tab =
    view === "history" || view === "timeline" || params.has("event") || params.has("day")
      ? "timeline"
      : view === "channels"
        ? "channels"
        : view === "info"
          ? "info"
          : "deliveries";
  useEffect(() => {
    if (view === "repository" && data && !denied) {
      nav.go(routes.work() + "?" + new URLSearchParams({ project: id, view: "changes" }), {
        replace: true,
      });
    }
  }, [view, data, denied, id, nav.go]);
  const setTab = (next: "channels" | "info" | "timeline" | "deliveries") => {
    if (next === tab) return;
    setParams((previous) => {
      const changed = new URLSearchParams(previous);
      changed.delete("event");
      changed.delete("day");
      changed.set("view", next);
      return changed;
    });
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectMagic = useRef<HTMLDivElement>(null);
  const save = useMutation({
    mutationFn: async (input: {
      brief: ProjectBrief;
      expected_revision: number;
      expected_goal?: string;
    }) =>
      ProjectOverviewSchema.parse(
        await api(apiPaths.project(id), {
          method: "PUT",
          body: JSON.stringify({
            ...input,
            brief: {
              goal: input.brief.goal,
              acceptance: input.brief.acceptance,
              links: input.brief.links,
              repositories: input.brief.repositories,
            },
          }),
        }),
      ),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, result);
      void client.invalidateQueries({ queryKey: ["workspaces", "projects"], exact: true });
      setError(null);
      if (projectMagic.current) playMagicMoment(projectMagic.current, "finish");
    },
    onError: (e) => {
      setError(failureMessage(e));
      void project.refetch();
    },
  });
  const compact = useCompactLayout();
  const open = (mode: Editor) => {
    if (data) {
      setError(null);
      setEdit({ mode, source: data });
    }
  };
  const close = () => {
    setEdit(null);
    setError(null);
  };
  return (
    <PaneShell className="project-overview">
      {compact && (
        <PaneHeader title={t("projects.overview")} icon={<FolderIcon className="size-4" />} />
      )}
      <div data-scroll-root className="project-scroll">
        <div className="project-page-body" data-deliveries={tab === "deliveries"}>
          <button
            className="project-back focus-outline"
            type="button"
            onClick={() => nav.go(routes.projects())}
          >
            <ChevronLeftIcon className="size-4" />
            {t("projects.allProjects")}
          </button>
          {!data || denied ? (
            <div className="project-load" role="status">
              {project.isPending ? t("projects.loading") : t("projects.unavailable")}
              {project.isError && (
                <Button size="sm" variant="outline" onClick={() => void project.refetch()}>
                  {t("projects.retry")}
                </Button>
              )}
            </div>
          ) : (
            <>
              <header className="project-heading project-identity">
                <div ref={projectMagic} className="project-heading-magic" aria-hidden="true">
                  <MagicMark />
                  <MagicMark />
                  <MagicMark />
                  <MagicMark />
                  <span className="project-heading-meteor">
                    <MagicMoment kind="meteor" />
                  </span>
                </div>
                <div className="project-identity-icon">
                  <ProjectIcon />
                </div>
                <div className="project-identity-copy">
                  <h1 dir="auto">{data.name}</h1>
                  {tab !== "info" && data.brief.goal && (
                    <p dir="auto" className="project-heading-goal">
                      {data.brief.goal}
                    </p>
                  )}
                  <div className="project-heading-meta">
                    <time dateTime={new Date(data.created_at).toISOString()}>
                      {t("projects.created", { date: projectDate(data.created_at) })}
                    </time>
                    {data.archived_at != null && <span>{t("projects.archived")}</span>}
                  </div>
                </div>
                <ProjectTools project={id} setup={() => setTab("info")} />
              </header>
              {error && !edit && (
                <div role="alert" className="project-error">
                  {error}
                </div>
              )}
              <div className="project-desk">
                <nav className="project-tabs" aria-label={t("projects.section")}>
                  <button
                    className="focus-outline"
                    aria-current={tab === "deliveries" ? "page" : undefined}
                    onClick={() => setTab("deliveries")}
                  >
                    <ActivityIcon className="size-4" />
                    {copy("业务变更", "Changes")}
                  </button>
                  {(
                    [
                      ["info", "projects.projectInfo", <DocumentIcon className="size-4" />],
                      ["channels", "projects.channels", <ChannelIcon variant="utility" />],
                    ] as const
                  ).map(([value, label, icon]) => (
                    <button
                      type="button"
                      key={value}
                      aria-current={value === tab ? "page" : undefined}
                      className="focus-outline"
                      onClick={() => setTab(value)}
                    >
                      {icon}
                      {t(label)}
                    </button>
                  ))}
                  <div className="project-nav-actions">
                    {data.archived_at == null && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => nav.go(scopedStudioUrl("rules", id))}
                      >
                        {copy("自动化", "Automation")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={data.archived_at != null}
                      onClick={() => nav.go(newTaskUrl(id))}
                    >
                      {copy("新建任务", "New task")}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("workspaces.projectSettings")}
                      title={t("workspaces.projectSettings")}
                      onClick={() => setSettingsOpen(true)}
                    >
                      <SettingsIcon className="size-4" aria-hidden />
                    </Button>
                  </div>
                </nav>
                <div className="project-desk-content">
                  {tab === "deliveries" && (
                    <ProjectDeliveriesView
                      project={id}
                      data={data}
                      onJump={onJump}
                      setup={() => setTab("info")}
                    />
                  )}
                  {tab === "timeline" && (
                    <ProjectTeamBoard
                      key={id}
                      workspaceId={id}
                      onJump={onJump}
                      onMembers={() => nav.toProjectMembers(id)}
                      canManage={data.can_edit}
                    />
                  )}
                  {tab === "channels" && (
                    <ProjectChannels workspaceId={id} canCreate={data.can_edit} />
                  )}
                  {tab === "info" && (
                    <div className="project-info-page">
                      <ProjectLocalWorkspace key={id} projectId={id} project={data} />
                      <div className="dl-actions">
                        <button onClick={() => nav.toProjectMembers(id)}>
                          {copy("项目成员", "Members")} ↗
                        </button>
                        <button onClick={() => nav.go(scopedStudioUrl("tasks", id))}>
                          {t("projects.openTasks")} ↗
                        </button>
                        <button
                          onClick={() => nav.go(scopedStudioUrl("changes", id) + "&source=git")}
                        >
                          {copy("工作区差异", "Local changes")} ↗
                        </button>
                        <button onClick={() => setTab("timeline")}>
                          {copy("近期活动", "Recent activity")} ↗
                        </button>
                      </div>
                      <section className="project-card">
                        <div className="project-card-head">
                          <h2>{t("projects.brief")}</h2>
                          {data.can_edit && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => open({ kind: "brief" })}
                            >
                              <EditIcon className="size-3.5" />
                              {t("projects.edit")}
                            </Button>
                          )}
                        </div>
                        {data.brief.goal || data.brief.acceptance ? (
                          <dl className="project-brief-fields">
                            {data.brief.goal && (
                              <div>
                                <dt>{t("projects.goal")}</dt>
                                <dd className="project-text" dir="auto">
                                  {data.brief.goal}
                                </dd>
                              </div>
                            )}
                            {data.brief.acceptance && (
                              <div>
                                <dt>{t("projects.acceptance")}</dt>
                                <dd className="project-text" dir="auto">
                                  {data.brief.acceptance}
                                </dd>
                              </div>
                            )}
                          </dl>
                        ) : (
                          <p className="project-muted">{t("projects.emptyBrief")}</p>
                        )}
                      </section>
                      <section className="project-card">
                        <div className="project-card-head">
                          <h2>{t("projects.links")}</h2>
                          {data.can_edit && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={data.brief.links.length >= 24}
                              onClick={() => open({ kind: "link", url: null })}
                            >
                              <PlusIcon className="size-3.5" />
                              {t("projects.addLink")}
                            </Button>
                          )}
                        </div>
                        {!data.brief.links.length ? (
                          <p className="project-muted">{t("projects.noLinks")}</p>
                        ) : (
                          <ul className="project-resources">
                            {data.brief.links.map((link) => {
                              const url = new URL(link.url);
                              const name = link.title || url.host;
                              const path = url.pathname === "/" ? "" : url.pathname;
                              const detail = link.title
                                ? url.host + path
                                : path + url.search + url.hash;
                              return (
                                <li key={link.url}>
                                  <a
                                    href={link.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={link.url}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      void getPlatform()
                                        .files.openExternal(link.url)
                                        .catch(() => setError(t("projects.linkFailed")));
                                    }}
                                  >
                                    <span className="project-resource-icon">
                                      <LinkIcon className="size-4" aria-hidden />
                                    </span>
                                    <span className="project-resource-copy">
                                      <strong dir="auto">{name}</strong>
                                      {detail && <small dir="ltr">{detail}</small>}
                                    </span>
                                    <OpenExternalIcon
                                      className="size-3.5 shrink-0 text-text-muted"
                                      aria-hidden
                                    />
                                  </a>
                                  {data.can_edit && (
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label={t("projects.editNamedLink", {
                                        name: link.title || link.url,
                                      })}
                                      onClick={() => open({ kind: "link", url: link.url })}
                                    >
                                      <EditIcon className="size-3.5" />
                                    </Button>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </section>
                    </div>
                  )}
                </div>
              </div>
              {settingsOpen && (
                <WorkspaceSettingsDialog
                  open
                  onOpenChange={setSettingsOpen}
                  workspaceId={id}
                  workspaceName={data.name}
                  archivedAt={data.archived_at}
                  capabilities={workspaceCapabilities({ owner_agent_id: null })}
                  onDeleted={() => nav.go(routes.projects())}
                  onLeft={() => nav.go(routes.projects())}
                />
              )}
              {edit && (
                <ProjectEditor
                  mode={edit.mode}
                  initial={edit.source}
                  latest={data}
                  error={error}
                  pending={save.isPending}
                  close={close}
                  refresh={async () => {
                    const fresh = await project.refetch();
                    if (fresh.isSuccess) {
                      setError(null);
                      return fresh.data;
                    }
                  }}
                  save={async (brief, revision, expectedGoal) => {
                    await save.mutateAsync({
                      brief,
                      expected_revision: revision,
                      expected_goal: revision === 0 ? expectedGoal : undefined,
                    });
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>
    </PaneShell>
  );
}
