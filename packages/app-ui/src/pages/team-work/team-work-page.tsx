import { useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiPaths, ProjectSummarySchema, ProjectWorkSchema } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { Button } from "@/components/ui/button";
import { CreateAgentDialog } from "@/features/agents/components/create-agent-dialog";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useAgentAvailability, useAgents } from "@/features/agents/hooks/hooks";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { useWorkspaceMemberLists } from "@/features/workspaces/hooks";
import { CreateWorkspaceDialog } from "@/features/workspaces/create-workspace-dialog";
import { ActivityIcon, ArrowUpRightIcon, CodeIcon, MembersIcon, PlusIcon } from "@/icons";
import { api } from "@/lib/api";
import { getCurrentUserId } from "@/features/session/current-user";
import { t } from "@/lib/i18n";
import { usePageLive } from "@/navigation/page-stack";
import { scopedStudioUrl, studioTaskUrl } from "@/navigation/project-studio";
import { routes, useNav } from "@/router";
import { AgentEvidence } from "./agent-evidence";
import { AgentTasks } from "./agent-tasks";
import { ExecutionBoard, MemberDirectory, RunRecord } from "./execution-board";
import { activeProjects, teamRoster } from "./team-work-model";
import { DeliveryReview } from "./delivery-review";
import { useDirectPairs, findAgentDirectPair } from "@/features/direct-pairs/hooks";
import { ReviewInbox } from "./review-inbox";
import { ActionQueue } from "./bot-queue";
import { AutomationDesk } from "./automation-desk";
import "./team-work.css";
import "./delivery-center.css";

const views = {
  inbox: "teamWork.inbox",
  work: "teamWork.execution",
  changes: "taskPage.deliveryRecords",
  rules: "teamWork.rules",
} as const;
function MemberMessage({ agent }: { agent: { id: string; session_scope?: string } }) {
  const pairs = useDirectPairs();
  const nav = useNav();
  const pair = findAgentDirectPair(pairs, agent.id);
  if (pair?.read_only || (!pair && agent.session_scope !== "agent")) return null;
  return (
    <button
      type="button"
      className="tw-profile-link focus-outline"
      onClick={() =>
        pair
          ? nav.toDirect(pair.conversation_id)
          : nav.toDirectDraft({ kind: "agent", id: agent.id })
      }
    >
      {t("agents.sendDirectMessage")}
    </button>
  );
}
function DirectoryStatus({ id }: { id: string }) {
  const availability = useAgentAvailability(id);
  return (
    <span className="tw-status" data-status={availability}>
      <i aria-hidden />
      {t(
        availability === "online"
          ? "teamWork.reachable"
          : availability === "offline"
            ? "teamWork.offline"
            : "teamWork.directoryStatus",
      )}
    </span>
  );
}

interface TeamWorkProps {
  onJump: (target: MessageJumpTarget) => boolean;
  /** Same resolved scope as the sidebar, including the first render of bare /work. */
  projectScope: string | null;
}

export function TeamWorkPage(props: TeamWorkProps) {
  return usePageLive() ? <VisibleTeamWorkPage {...props} /> : null;
}

function VisibleTeamWorkPage({ onJump, projectScope }: TeamWorkProps) {
  const nav = useNav();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const [creating, setCreating] = useState<"agent" | "project" | null>(null);
  const projects = useQuery({
    queryKey: ["workspaces", "projects"],
    queryFn: async ({ signal }) =>
      ProjectSummarySchema.array().parse(await api(apiPaths.projects, { signal })),
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const choices = useMemo(
    () => activeProjects(projects.isError ? [] : (projects.data ?? [])),
    [projects.data, projects.isError],
  );
  const requested = params.get("project") ?? projectScope;
  const project = choices.find((item) => item.id === requested);
  const missingScope = !!requested && projects.isSuccess && !project;
  const projectId = project?.id ?? null;
  const directory = useAgents({
    enabled: !missingScope && !projectId && (requested === "" || projects.isSuccess),
  });
  const members = useWorkspaceMemberLists(projectId);
  const work = useQuery({
    queryKey: ["workspaces", projectId, "team-activity"],
    queryFn: async ({ signal }) =>
      ProjectWorkSchema.parse(await api(apiPaths.projectWork(projectId!), { signal })),
    enabled: !!projectId,
    refetchInterval: projectId ? 5000 : false,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const agents =
    missingScope || (projectId ? members.isError || work.isError : directory.isError)
      ? []
      : ((projectId ? members.data?.agents : directory.data) ?? []);
  const source = projectId && !work.isError ? work.data : undefined;
  const rows = useMemo(() => teamRoster(agents, source), [agents, source]);
  const avatars = useAgentAvatarObjectUrls(agents);
  const view = params.get("view");
  const active = view === "inbox" || view === "rules" || view === "changes" ? view : "work";
  const changesView = active === "changes";
  const requestedAgent = params.get("member");
  const selected = requestedAgent ? rows.find((r) => r.agent.id === requestedAgent) : undefined;
  const selectedId = selected?.agent.id;
  const choose = (scope: string | null, agent?: string, stage?: "in_review") => {
    const next = new URLSearchParams(search);
    next.set("project", scope ?? "");
    for (const key of [
      "view",
      "source",
      "channel",
      "example",
      "executor",
      "taskReview",
      "fromTask",
    ])
      next.delete(key);
    if (stage) next.set("stage", stage);
    else next.delete("stage");
    if (agent) next.set("member", agent);
    else next.delete("member");
    nav.go(pathname + "?" + next.toString(), { replace: !agent || !!requestedAgent });
  };
  const openTask = (id: string) => nav.go(studioTaskUrl(projectId ?? requested, id));
  const failed =
    (requested !== "" && projects.isError) ||
    (projectId ? !changesView && (work.isError || members.isError) : directory.isError);
  const loading =
    (requested !== "" && projects.isPending) ||
    (projectId ? !changesView && (!work.data || !members.data) : directory.isPending);
  const retry = () => {
    if (projects.isError) void projects.refetch();
    if (projectId) {
      void members.refetch();
      void work.refetch();
    } else if (directory.isError) void directory.refetch();
  };
  return (
    <div className="team-work" data-scroll-root>
      <div className="tw-inner" data-studio={projectId ? active : undefined}>
        {((!projectId && active !== "inbox") || active === "work" || active === "changes") && (
          <header className="tw-document-head">
            <h1>{t(views[active])}</h1>
            <div className="tw-context">
              {project && (
                <span className="min-w-0 truncate" dir="auto">
                  {project.name}
                </span>
              )}
              {!missingScope && (
                <button
                  type="button"
                  className="tw-doc-action focus-outline"
                  onClick={() => nav.go(scopedStudioUrl("tasks", projectId ?? requested))}
                >
                  {t(changesView ? "taskPage.backToTasks" : "teamWork.taskBoard")}
                </button>
              )}
            </div>
          </header>
        )}
        {missingScope ? (
          <div className="tw-blank" role="alert">
            <p>{t("teamWork.missingProject")}</p>
            <Button size="sm" variant="outline" onClick={() => choose(null)}>
              {t("teamWork.globalScope")}
            </Button>
          </div>
        ) : failed ? (
          <div className="tw-blank" role="alert">
            <p>{t("teamWork.readFailure")}</p>
            <Button size="sm" variant="outline" onClick={retry}>
              {t("common.retry")}
            </Button>
          </div>
        ) : loading ? (
          <div className="tw-blank" role="status">
            {t("common.loading")}
          </div>
        ) : active === "inbox" ? (
          <div className="bt-inbox" data-global={!projectId}>
            <ActionQueue
              project={projectId}
              projects={choices.map((p) => p.id)}
              agents={agents}
              jump={onJump}
            />
            {projectId && (
              <ReviewInbox
                initial={params.get("taskReview")}
                agents={agents}
                project={projectId}
                key={projectId}
                onJump={onJump}
              />
            )}
          </div>
        ) : projectId && active === "rules" ? (
          <AutomationDesk
            jump={onJump}
            key={JSON.stringify([projectId, search])}
            project={projectId}
            params={params}
            agents={agents}
          />
        ) : projectId && changesView ? (
          <DeliveryReview
            key={projectId}
            project={projectId}
            work={source}
            onJump={onJump}
            pending={work.isPending}
            failed={work.isError}
            retry={() => void work.refetch()}
          />
        ) : projectId && source && !requestedAgent ? (
          rows.length ? (
            <ExecutionBoard
              key={projectId}
              rows={rows}
              avatars={avatars}
              openMember={(id, stage) => choose(projectId, id, stage)}
              projectId={projectId}
              work={source}
              openTask={openTask}
            />
          ) : (
            <section className="tw-inspect-empty">
              <p>{t("teamWork.noProjectAgents")}</p>
              <Button variant="outline" size="sm" onClick={() => nav.go(routes.project(projectId))}>
                {t("teamWork.projectOpen")}
              </Button>
            </section>
          )
        ) : changesView && !projectId && !requestedAgent ? (
          <section className="tw-blank">
            <CodeIcon aria-hidden className="size-6" />
            <h2>{t("teamWork.review")}</h2>
            <p>{t(choices.length ? "teamWork.chooseEvidence" : "teamWork.noProjects")}</p>
            {!choices.length && (
              <Button size="sm" variant="outline" onClick={() => setCreating("project")}>
                {t("teamWork.newProject")}
              </Button>
            )}
          </section>
        ) : requestedAgent && !selected ? (
          <div className="tw-blank" role="alert">
            <p>{t("teamWork.missingMember")}</p>
            <Button size="sm" variant="outline" onClick={() => choose(projectId)}>
              {t("teamWork.roster")}
            </Button>
          </div>
        ) : !rows.length ? (
          <div className="tw-blank">
            <span className="tw-empty-mark">
              <MembersIcon aria-hidden />
            </span>
            <h2>{t(projectId ? "teamWork.noProjectAgents" : "teamWork.noAgents")}</h2>
            {projectId ? (
              <Button variant="outline" onClick={() => nav.go(routes.project(projectId))}>
                {t("teamWork.projectOpen")}
              </Button>
            ) : (
              <div className="tw-first-actions">
                <Button variant="primary" onClick={() => setCreating("project")}>
                  <PlusIcon aria-hidden className="size-4" />
                  {t("teamWork.newProject")}
                </Button>
                <Button variant="outline" onClick={() => setCreating("agent")}>
                  {t("teamWork.addAgent")}
                </Button>
              </div>
            )}
          </div>
        ) : !selected ? (
          <section className="tw-directory-section">
            <div className="tw-board-bar">
              <h2>
                {t("teamWork.roster")} <b>{rows.length}</b>
              </h2>
              <Button variant="outline" size="sm" onClick={() => setCreating("agent")}>
                <PlusIcon aria-hidden className="size-4" />
                {t("teamWork.addAgent")}
              </Button>
            </div>
            <MemberDirectory rows={rows} avatars={avatars} openMember={(id) => choose(null, id)} />
            <p className="tw-board-foot">{t("teamWork.chooseEvidence")}</p>
            {projects.isSuccess && !choices.length && (
              <Button variant="outline" size="sm" onClick={() => setCreating("project")}>
                {t("teamWork.newProject")}
              </Button>
            )}
          </section>
        ) : (
          <div className="tw-member-page">
            <button
              type="button"
              className="tw-back focus-outline"
              onClick={() => choose(projectId)}
            >
              <span aria-hidden>←</span> {t(projectId ? "teamWork.projectTeam" : "teamWork.roster")}
            </button>
            <section
              key={JSON.stringify([projectId, selectedId])}
              className="tw-detail"
              aria-label={t("teamWork.selectedAgent")}
            >
              <header className="tw-profile">
                <AgentAvatar
                  runtime={selected.agent.runtime}
                  size={AVATAR_PX["3xl"]}
                  avatarObjectUrl={avatars.get(selected.agent.id)}
                  alt=""
                />
                <div className="tw-identity">
                  <h2 dir="auto">{selected.name}</h2>
                  <div>
                    {!projectId ? (
                      <DirectoryStatus id={selected.agent.id} />
                    ) : (
                      <span className="tw-status" data-status={selected.status}>
                        <i aria-hidden />
                        {t(`projects.teamStatus_${selected.status}`)}
                      </span>
                    )}
                    <small>
                      {selected.agent.runtime}
                      {selected.agent.model ? ` · ${selected.agent.model}` : ""}
                    </small>
                  </div>
                </div>
                <MemberMessage agent={selected.agent} />
                {projectId && selected.agent.created_by_user_id === getCurrentUserId() && (
                  <button
                    type="button"
                    className="tw-profile-link focus-outline"
                    onClick={() =>
                      nav.go(
                        routes.work() +
                          "?" +
                          new URLSearchParams({
                            project: projectId,
                            view: "rules",
                            executor: selected.agent.id,
                          }),
                      )
                    }
                  >
                    {t("teamWork.rules")}
                  </button>
                )}
                <button
                  type="button"
                  className="tw-profile-link focus-outline"
                  onClick={() => nav.go(routes.membersAgent(selected.agent.id))}
                >
                  {t("teamWork.profile")}
                  <ArrowUpRightIcon aria-hidden />
                </button>
              </header>
              {projectId && selected.status === "running" && (
                <section className="tw-run">
                  <h3>
                    <ActivityIcon aria-hidden />
                    {t("teamWork.currentRun")}
                  </h3>
                  {selected.runs.length ? (
                    <ul>
                      {selected.runs.map((run, i) => (
                        <li key={run.channel_id + ":" + run.started_at + ":" + i}>
                          <RunRecord run={run} projectId={projectId} openTask={openTask} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="tw-note">{t("teamWork.busyElsewhere")}</p>
                  )}
                </section>
              )}
              <AgentTasks
                initialStage={params.get("stage") === "in_review" ? "in_review" : undefined}
                agentId={selected.agent.id}
                projectId={projectId}
                openTask={openTask}
              />
              {source && projectId ? (
                <AgentEvidence
                  agentId={selected.agent.id}
                  projectId={projectId}
                  work={source}
                  onJump={onJump}
                />
              ) : (
                <section className="tw-section">
                  <h3>
                    <CodeIcon aria-hidden />
                    {t("teamWork.evidence")}
                  </h3>
                  <p className="tw-note">
                    {t(
                      choices.length
                        ? "teamWork.chooseEvidence"
                        : projects.isError
                          ? "projects.listError"
                          : projects.isPending
                            ? "common.loading"
                            : "teamWork.noProjects",
                    )}
                  </p>
                  {projects.isError ? (
                    <Button variant="outline" size="sm" onClick={() => void projects.refetch()}>
                      {t("common.retry")}
                    </Button>
                  ) : (
                    !choices.length &&
                    projects.isSuccess && (
                      <Button variant="outline" size="sm" onClick={() => setCreating("project")}>
                        {t("teamWork.newProject")}
                      </Button>
                    )
                  )}
                </section>
              )}
            </section>
          </div>
        )}
      </div>
      {creating === "agent" && (
        <CreateAgentDialog
          open
          onOpenChange={(open) => !open && setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            choose(null, id);
          }}
        />
      )}
      {creating === "project" && (
        <CreateWorkspaceDialog
          open
          withRequirementGoal
          onOpenChange={(open) => !open && setCreating(null)}
          onCreated={({ workspaceId }) => {
            setCreating(null);
            nav.go(routes.project(workspaceId));
          }}
        />
      )}
    </div>
  );
}
