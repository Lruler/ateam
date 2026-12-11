import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { ArrowLeftIcon, PlusIcon } from "@/icons";
import { useNav, routes, type MembersScope } from "@/router";
import { useNavigationDriver } from "@/navigation/provider";
import { useNativeBar } from "@/components/layout/native-page-bar";
import { usePageLive } from "@/navigation/page-stack";
import { useChannelSettingsDetail } from "@/features/conversation-shell/use-channel-settings-detail";
import { ChannelMembersPage } from "@/features/conversation-shell/components/channel-members-page";
import { useChannelAgentRuntime } from "@/features/channels/hooks";
import { useConversationMembers } from "./use-conversation-members";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { useUsersById } from "@/features/users/hooks";
import { useAddWorkspaceMember, useWorkspaceMemberLists } from "@/features/workspaces/hooks";
import { WorkspaceMembersPanel } from "@/features/workspaces/manage-members-popover";
import { CreateAgentDialog } from "@/features/agents/components/create-agent-dialog";
import { MemberDirectory, type DirectoryMember } from "./member-directory";
import { t } from "@/lib/i18n";
import "./member-directory.css";

const EMPTY_LIST: readonly never[] = [];

export function ScopedMembersPage({
  scope,
  projectName,
}: {
  scope: MembersScope;
  projectName?: string;
}) {
  return scope.kind === "project" ? (
    <ProjectMembersPage key={scope.id} projectId={scope.id} projectName={projectName} />
  ) : (
    <ConversationMembersDirectory key={scope.id} channelId={scope.id} />
  );
}

function DirectoryPage({
  title,
  fallback,
  actions,
  children,
}: {
  title: string;
  fallback: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const nav = useNav();
  const { backPage } = useNavigationDriver();
  const native = useNativeBar(
    useMemo(() => ({ title, titleAction: null, actions: [], tabs: null, addTabs: null }), [title]),
  );
  return (
    <main className="member-directory-page" aria-label={title}>
      {native.clearance}
      <div className="member-directory-body">
        <header className="member-directory-header">
          {!native.active ? (
            <button
              type="button"
              className="member-directory-back"
              aria-label={t("common.back")}
              onClick={() => (backPage ? nav.navigateBack() : nav.go(fallback, { replace: true }))}
            >
              <ArrowLeftIcon className="size-4" aria-hidden />
            </button>
          ) : null}
          <h1 className={native.active ? "sr-only" : undefined}>{title}</h1>
          {actions ? <div className="member-directory-page-actions">{actions}</div> : null}
        </header>
        {children}
      </div>
    </main>
  );
}

function ProjectMembersPage({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName?: string;
}) {
  const nav = useNav();
  const live = useRef(true);
  live.current = usePageLive();
  const query = useWorkspaceMemberLists(projectId);
  const addMember = useAddWorkspaceMember(projectId);
  const roster = query.isError ? undefined : query.data;
  const agents = roster?.agents ?? EMPTY_LIST;
  const humans = roster?.humans ?? EMPTY_LIST;
  const agentAvatars = useAgentAvatarObjectUrls(agents);
  const humanAvatars = useUserAvatarObjectUrls(humans);
  const [managing, setManaging] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [enrollmentRetry, setEnrollmentRetry] = useState<string | null>(null);
  const canManage = roster?.viewerRole != null;
  useEffect(() => {
    if (!canManage) setCreateOpen(false);
  }, [canManage]);
  const members: DirectoryMember[] = [
    ...agents.map((a) => ({
      kind: "agent" as const,
      id: a.id,
      name: a.name,
      displayName: a.display_name,
      avatarUrl: agentAvatars.get(a.id) ?? null,
      runtime: a.runtime,
      description: a.description,
      scope: a.session_scope,
    })),
    ...humans.map((user) => ({
      kind: "human" as const,
      id: user.user_id,
      name: user.name,
      displayName: user.display_name,
      avatarUrl: humanAvatars.get(user.id) ?? null,
      role: t(`workspaces.${user.role}`),
    })),
  ];
  const openCreatedAgent = (id: string) => {
    if (live.current) nav.go(routes.membersAgent(id) + "?view=activity");
  };
  const enroll = (id: string) => {
    setEnrollmentRetry(null);
    addMember.mutate(
      { kind: "agent", agent_id: id },
      {
        onSuccess: () => openCreatedAgent(id),
        onError: () => setEnrollmentRetry(id),
      },
    );
  };
  return (
    <DirectoryPage
      title={t("projects.members")}
      fallback={routes.project(projectId)}
      actions={
        canManage ? (
          <>
            <button
              type="button"
              className="member-directory-action"
              aria-pressed={managing}
              onClick={() => setManaging((current) => !current)}
            >
              {t("conversationShell.memberDirectoryManage")}
            </button>
            <button
              type="button"
              className="member-directory-action"
              disabled={addMember.isPending}
              onClick={() => setCreateOpen(true)}
            >
              <PlusIcon className="size-4" aria-hidden />
              {t("agentPage.newAgent")}
            </button>
          </>
        ) : null
      }
    >
      {enrollmentRetry ? (
        <div className="member-directory-notice" role="alert">
          <p>{t("conversationShell.memberDirectoryEnrollmentFailed")}</p>
          {canManage ? (
            <button
              type="button"
              className="member-directory-action"
              onClick={() => enroll(enrollmentRetry)}
            >
              {t("common.retry")}
            </button>
          ) : null}
        </div>
      ) : null}
      {managing && canManage ? (
        <WorkspaceMembersPanel workspaceId={projectId} />
      ) : (
        <MemberDirectory
          context={projectName}
          members={members}
          status={query.isError ? "error" : query.isPending ? "loading" : "ready"}
          retry={() => {
            void query.refetch();
          }}
        />
      )}
      {createOpen && canManage ? (
        <CreateAgentDialog
          open
          onOpenChange={setCreateOpen}
          onCreated={openCreatedAgent}
          projectEnrollment={{ onEnroll: enroll }}
        />
      ) : null}
    </DirectoryPage>
  );
}

function ConversationMembersDirectory({ channelId }: { channelId: string }) {
  const detail = useChannelSettingsDetail(channelId);
  const channel = detail.isError ? undefined : detail.data?.channel;
  const rosterTarget = channel && detail.data?.is_member ? channelId : null;
  const roster = useConversationMembers(rosterTarget);
  const status =
    detail.isError || roster.readError
      ? "error"
      : detail.isPending || (rosterTarget && roster.status === "loading")
        ? "loading"
        : rosterTarget && roster.status === "resolved"
          ? "ready"
          : "error";
  const confirmedMembers = status === "ready" ? roster.members : EMPTY_LIST;
  const dataTarget = status === "ready" ? rosterTarget : null;
  const { data: agentRuntime } = useChannelAgentRuntime(dataTarget);
  const { data: agents = EMPTY_LIST } = useAgents({ enabled: !!dataTarget });
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const rosterAgentSources = useMemo(
    () =>
      confirmedMembers.flatMap((member) => {
        const agent = member.kind === "agent" ? agentsById.get(member.agent_id) : undefined;
        return agent ? [agent] : [];
      }),
    [agentsById, confirmedMembers],
  );
  const agentAvatars = useAgentAvatarObjectUrls(rosterAgentSources);
  const usersById = useUsersById();
  const humanSources = useMemo(
    () =>
      confirmedMembers.flatMap((member) =>
        member.kind === "human"
          ? [
              {
                id: member.user_id,
                avatar_url: member.avatar_url ?? usersById.get(member.user_id)?.avatar_url ?? null,
              },
            ]
          : [],
      ),
    [confirmedMembers, usersById],
  );
  const humanAvatars = useUserAvatarObjectUrls(humanSources);
  const members: DirectoryMember[] = confirmedMembers.map((member) => {
    if (member.kind === "human") {
      return {
        kind: "human",
        id: member.user_id,
        name: member.name,
        displayName: member.display_name,
        avatarUrl: humanAvatars.get(member.user_id) ?? null,
      };
    }
    const agent = agentsById.get(member.agent_id);
    return {
      kind: "agent",
      id: member.agent_id,
      name: member.name,
      displayName: member.display_name,
      avatarUrl: agentAvatars.get(member.agent_id) ?? null,
      runtime: member.runtime,
      scope: agent?.session_scope,
      description: agent?.description,
    };
  });
  const { search } = useLocation();
  const requestedManage = new URLSearchParams(search).get("manage") === "1";
  const [managing, setManaging] = useState(requestedManage);
  const addScope =
    channel &&
    channel.roster_policy === "open" &&
    channel.closed_at === null &&
    channel.archived_at === null &&
    rosterTarget
      ? channel.workspace_id
      : null;
  const canManage =
    status === "ready" && (!!addScope || [...roster.removability.values()].some(Boolean));
  return (
    <DirectoryPage
      title={t("conversationShell.memberDirectoryTitle")}
      fallback={
        channel?.workspace_id && rosterTarget
          ? routes.chatChannel(channel.workspace_id, channelId)
          : routes.chat()
      }
      actions={
        canManage ? (
          <button
            type="button"
            className="member-directory-action"
            aria-pressed={managing}
            onClick={() => setManaging((current) => !current)}
          >
            {t("conversationShell.memberDirectoryManage")}
          </button>
        ) : null
      }
    >
      {canManage && managing ? (
        <ChannelMembersPage
          channelId={channelId}
          workspaceId={addScope}
          autoFocus={requestedManage}
          agentRuntime={agentRuntime}
          agentAvatarUrls={agentAvatars}
          actions={null}
        />
      ) : (
        <MemberDirectory
          context={channel?.title}
          conversation={{ runtime: agentRuntime }}
          members={members}
          status={status}
          retry={
            detail.isError
              ? () => {
                  void detail.refetch();
                }
              : roster.readError && roster.status === "loading"
                ? roster.retry
                : undefined
          }
        />
      )}
    </DirectoryPage>
  );
}
