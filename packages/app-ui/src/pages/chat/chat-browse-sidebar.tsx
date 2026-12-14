import { useMemo, type ReactNode } from "react";
import { useEventCallback } from "@/hooks/use-event-callback";
import { routes } from "@/router";
import { scopedStudioUrl } from "@/navigation/project-studio";
import { ChatSidebar } from "./sidebar/chat-sidebar";
import type { WorkspaceActions } from "./use-workspace-actions";
import type { ChatShellModel } from "@/features/conversation-shell/conversation-shell-models";

/** Chat navigation and creation use the same routes in native and desktop shells. */
export function ChatBrowseSidebar({
  model,
  actions,
  fill = false,
  embedded = false,
  activeWorkspaceId,
  navigationActions,
  reminderCount,
  onOpenReminders,
}: {
  model: ChatShellModel;
  actions: WorkspaceActions;
  fill?: boolean;
  embedded?: boolean;
  activeWorkspaceId?: string | null;
  navigationActions?: ReactNode;
  reminderCount?: number;
  onOpenReminders?: () => void;
}): JSX.Element {
  const {
    nav,
    view,
    route,
    selectedWorkspaceId,
    directDraftTarget,
    workspaces,
    workspacesLoading,
    workspacesLoadFailed,
    retryWorkspaces,
    agentsById,
    savedItems,
    attentionBadges,
    handleSelectChannel,
    handleJumpToMessage,
    sidebarSelectedConversationId,
  } = model;

  const rows = useMemo(
    () =>
      workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        owner_agent_id: workspace.owner_agent_id,
        owner_user_id: workspace.owner_user_id,
        unread: attentionBadges?.by_workspace?.[workspace.id] ?? 0,
        muted: attentionBadges?.muted_workspace_ids?.includes(workspace.id) ?? false,
        archived: workspace.archived_at !== null,
        created_at: workspace.created_at,
      })),
    [workspaces, attentionBadges],
  );
  const selectChannel = useEventCallback(handleSelectChannel);
  const selectDirectPair = useEventCallback(nav.toDirect);
  const selectDirectDraft = useEventCallback(nav.toDirectDraft);
  const createChannel = useEventCallback(actions.setCreateChannelWorkspaceId);
  const openProject = useEventCallback((workspaceId: string) =>
    nav.go(routes.project(workspaceId)),
  );
  const openProjectTasks = useEventCallback((workspaceId: string) =>
    nav.go(scopedStudioUrl("tasks", workspaceId)),
  );
  const openWorkspaceSettings = useEventCallback(actions.setWorkspaceSettingsId);
  const createWorkspace = useEventCallback(actions.openCreateWorkspace);
  const selectSaved = useEventCallback(nav.toChatSaved);
  const selectArchived = useEventCallback(nav.toChatArchived);
  const selectSearch = useEventCallback(() => nav.toChatSearch());
  const openThread = useEventCallback(
    (target: {
      workspaceId: string | null;
      conversationId: string;
      threadRootId: string;
      messageId: string;
    }) =>
      handleJumpToMessage({
        workspaceId: target.workspaceId ?? undefined,
        channelId: target.conversationId,
        threadRootId: target.threadRootId,
        messageId: target.messageId,
      }),
  );

  return (
    <ChatSidebar
      embedded={embedded}
      fill={fill}
      navigationActions={navigationActions}
      reminderCount={reminderCount}
      onOpenReminders={onOpenReminders}
      workspacesLoading={workspacesLoading}
      retryWorkspaces={workspacesLoadFailed ? retryWorkspaces : undefined}
      workspaces={rows}
      activeWorkspaceId={
        activeWorkspaceId !== undefined
          ? activeWorkspaceId
          : (route.workspaceId ?? selectedWorkspaceId)
      }
      agentsById={agentsById}
      selectedChannelId={sidebarSelectedConversationId}
      onSelectChannel={selectChannel}
      onSelectDirectPair={selectDirectPair}
      draftTarget={directDraftTarget}
      onSelectDirectDraft={selectDirectDraft}
      onCreateChannel={createChannel}
      onOpenProject={openProject}
      onOpenProjectTasks={openProjectTasks}
      onOpenWorkspaceSettings={openWorkspaceSettings}
      onCreateWorkspace={createWorkspace}
      savedActive={view === "saved"}
      onSelectSaved={selectSaved}
      archivedActive={view === "archived"}
      onSelectArchived={selectArchived}
      searchActive={view === "search"}
      onSelectSearch={selectSearch}
      savedCount={savedItems?.length}
      onOpenThread={openThread}
    />
  );
}
