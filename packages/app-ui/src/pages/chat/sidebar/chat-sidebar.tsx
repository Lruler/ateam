import { memo, useMemo, useRef, useState, type ReactNode } from "react";
import { useListReadingPosition } from "@/navigation/view-memory";
import { Brandmark } from "@/components/brand/brandmark";
import { iconMarkup, nativeActionGroups, useNativeBar } from "@/components/layout/native-page-bar";
import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import {
  ArchiveIcon,
  BellIcon,
  BookmarkIcon,
  FolderIcon,
  GroupChatIcon,
  PlusIcon,
  SearchIcon,
  DirectMessageIcon,
  EditIcon,
} from "@/icons";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import type { AgentDto } from "@silverhand/shared";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import {
  useAgentAvatarObjectUrls,
  type AgentAvatarSource,
} from "@/features/agents/hooks/avatar-hooks";
import { SortableGroup } from "@/components/layout/list-drag-sort";
import { SortableSidebarBranch } from "@/components/layout/sidebar-branch-drag";
import { Sidebar } from "@/components/layout/sidebar";
import { partitionRailWorkspaces } from "@/features/workspaces/home-grouping";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { useSidebarStyle } from "@/features/conversation-shell/use-sidebar-style";
import { useSidebarSort } from "../model/use-sidebar-sort";
import { reorderWorkspaceBranches, sidebarBranches } from "../model/sidebar-branches";
import { ChatProjectsLoadError } from "../chat-welcome";
import { WorkspaceBranch, type WorkspaceItem } from "./workspaces-panel";
import { FavoritesGroup } from "./favorites-panel";
import { DirectMessagesGroup } from "./direct-messages-panel";
import { DirectPickerDialog } from "./direct-picker-dialog";
import { RecentList } from "./recent-list";
import { t } from "@/lib/i18n";
import "./studio-chat-sidebar.css";

interface ChatSidebarProps {
  embedded?: boolean;
  fill?: boolean;
  navigationActions?: ReactNode;
  reminderCount?: number;
  onOpenReminders?: () => void;
  workspaces: WorkspaceItem[];
  activeWorkspaceId: string | null;
  workspacesLoading: boolean;
  retryWorkspaces?: () => void;
  agentsById?: ReadonlyMap<string, AgentDto>;
  selectedChannelId: string | null;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  onCreateChannel: (workspaceId: string) => void;
  onOpenProject: (workspaceId: string) => void;
  onOpenProjectTasks: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
  onSelectDirectPair: (conversationId: string) => void;
  draftTarget: DirectMessageTarget | null;
  onSelectDirectDraft: (target: DirectMessageTarget) => void;
  onCreateWorkspace: (trigger: HTMLButtonElement) => void;
  savedActive: boolean;
  onSelectSaved: () => void;
  archivedActive: boolean;
  onSelectArchived: () => void;
  searchActive: boolean;
  onSelectSearch: () => void;
  savedCount: number | undefined;
  onOpenThread: (target: {
    workspaceId: string | null;
    conversationId: string;
    threadRootId: string;
    messageId: string;
  }) => void;
}

export const ChatSidebar = memo(function ChatSidebar(props: ChatSidebarProps): JSX.Element {
  const { allVisibleIds: watchWorkspaceIds, regular: projects, agentSpaces } = useMemo(
    () => partitionRailWorkspaces(props.workspaces),
    [props.workspaces],
  );
  const ownerAvatarSources = useMemo<AgentAvatarSource[]>(
    () =>
      props.workspaces.flatMap((workspace) => {
        const agent = workspace.owner_agent_id
          ? props.agentsById?.get(workspace.owner_agent_id)
          : undefined;
        return agent ? [{ id: agent.id, avatar_url: agent.avatar_url }] : [];
      }),
    [props.workspaces, props.agentsById],
  );
  const ownerAgentAvatarUrls = useAgentAvatarObjectUrls(ownerAvatarSources);
  const { order, reorder, pending, ready } = useSidebarSort();
  const branches = sidebarBranches(props.workspaces, order);
  const workspaceBranches = branches.filter((branch) => branch.kind === "workspace");
  const projectBranches = workspaceBranches.filter(({ workspace }) => !isAgentSpace(workspace));
  const workspaceContext = {
    selectedChannelId: props.selectedChannelId,
    onSelectChannel: props.onSelectChannel,
    onCreateChannel: props.onCreateChannel,
    onOpenProject: props.onOpenProject,
    onOpenProjectTasks: props.onOpenProjectTasks,
    onOpenWorkspaceSettings: props.onOpenWorkspaceSettings,
    agentsById: props.agentsById,
    ownerAgentAvatarUrls,
  };

  const readingPosition = useListReadingPosition("chat-list");
  const style = useSidebarStyle();
  const [directOpen, setDirectOpen] = useState(false);
  const newConversation = useRef<HTMLButtonElement>(null);
  const directTrigger = useRef<HTMLElement | null>(null);
  const openDirect = (trigger: HTMLElement | null) => {
    directTrigger.current = trigger;
    setDirectOpen(true);
  };
  const activeProject = projects.find((project) => project.id === props.activeWorkspaceId);
  const groupTargets = activeProject ? [activeProject] : projects;
  const renderWorkspaces = (items: typeof workspaceBranches) => (
    <SortableGroup
      ids={items.map((branch) => branch.id)}
      onReorder={(ids) => void reorder(reorderWorkspaceBranches(branches, ids))}
    >
      {items.map((branch) => (
        <SortableSidebarBranch key={branch.id} id={branch.id} disabled={!ready || pending}>
          <WorkspaceBranch
            workspace={branch.workspace}
            ctx={workspaceContext}
            active={props.activeWorkspaceId === branch.workspace.id}
          />
        </SortableSidebarBranch>
      ))}
    </SortableGroup>
  );

  const reminderCount = props.reminderCount ?? 0;
  const openReminders = !props.embedded && reminderCount > 0 ? props.onOpenReminders : undefined;
  const remindersLabel = t("ui.chatRemindersCount", { count: reminderCount });
  const [chatsBar, chatsBarHandlers] = nativeActionGroups(
    {
      title: t("chat.chats"),
      titleAction: null,
      largeTitle: true,
      tabs: null,
      addTabs: null,
      overflow: { label: t("chat.savedAndArchived"), icon: iconMarkup(BookmarkIcon) },
    },
    [
      [
        openReminders
          ? {
              id: "reminders",
              label: t("ui.chatReminders"),
              accessibilityLabel: remindersLabel,
              icon: iconMarkup(BellIcon),
              primary: true,
              dot: true,
              run: openReminders,
            }
          : null,
        {
          id: "search",
          label: t("common.search"),
          icon: iconMarkup(SearchIcon),
          primary: true,
          run: props.onSelectSearch,
        },
        {
          id: "saved",
          label: t("chat.saved"),
          icon: iconMarkup(BookmarkIcon),
          run: props.onSelectSaved,
        },
        {
          id: "archived",
          label: t("common.archived"),
          icon: iconMarkup(ArchiveIcon),
          run: props.onSelectArchived,
        },
      ],
    ],
  );
  const native = useNativeBar(props.fill ? chatsBar : null, chatsBarHandlers);

  return (
    <Sidebar
      name="workspaces"
      label={t("ui.studio.conversationTitle")}
      fill={props.fill}
      width="var(--sidebar-width)"
      sidebar={
        <>
          {native.active
            ? native.clearance
            : !props.embedded && (
                <header className="ateam-conversation-brand">
                  <Brandmark className="h-7 w-9 shrink-0" />
                  <strong>Ateam</strong>
                  {openReminders && (
                    <button
                      type="button"
                      className="ateam-sidebar-icon relative focus-outline"
                      onClick={openReminders}
                      aria-label={remindersLabel}
                      title={remindersLabel}
                    >
                      <BellIcon className="size-4" />
                      <span className="absolute end-0.5 top-0.5 size-1.5 rounded-full bg-[var(--unread)]" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ateam-sidebar-icon focus-outline"
                    onClick={props.onSelectSearch}
                    aria-label={t("common.search")}
                    title={t("common.search")}
                  >
                    <SearchIcon className="size-4" />
                  </button>
                </header>
              )}
          <nav
            {...readingPosition}
            data-scroll-root
            className="ateam-chat-navigation scrollbar-hide"
          >
            {props.navigationActions && (
              <div className="ateam-chat-actions">{props.navigationActions}</div>
            )}

            {props.retryWorkspaces ? (
              <ChatProjectsLoadError onRetry={props.retryWorkspaces} />
            ) : null}
            {style === "recent" ? (
              <>
                <div className="ateam-sidebar-section-heading">
                  <h2>{t("chat.recentConversations")}</h2>
                  <div className="flex items-center gap-1">
                    <AppDropdownMenu
                      align="end"
                      trigger={
                        <button
                          type="button"
                          ref={newConversation}
                          className="ateam-sidebar-icon focus-outline"
                          aria-label={t("chat.newConversation")}
                          title={t("chat.newConversation")}
                        >
                          <EditIcon className="size-4" />
                        </button>
                      }
                    >
                      {groupTargets.map((project) => (
                        <AppDropdownMenuItem
                          key={project.id}
                          icon={<GroupChatIcon className="size-4" />}
                          onSelect={() => props.onCreateChannel(project.id)}
                        >
                          {t("chat.createChannelIn", { name: project.name })}
                        </AppDropdownMenuItem>
                      ))}
                      <AppDropdownMenuItem
                        icon={<DirectMessageIcon className="size-4" />}
                        onSelect={() => openDirect(newConversation.current)}
                      >
                        {t("chat.startDirectMessage")}
                      </AppDropdownMenuItem>
                    </AppDropdownMenu>
                    <button
                      type="button"
                      className="ateam-sidebar-icon focus-outline"
                      onClick={(event) => props.onCreateWorkspace(event.currentTarget)}
                      aria-label={t("chat.newProject")}
                      title={t("chat.newProject")}
                    >
                      <PlusIcon className="size-4" />
                    </button>
                  </div>
                </div>
                <RecentList
                  workspaces={props.workspaces}
                  selectedConversationId={props.selectedChannelId}
                  onSelectChannel={props.onSelectChannel}
                  onSelectDirectPair={props.onSelectDirectPair}
                  onOpenThread={props.onOpenThread}
                  onCreateChannel={props.onCreateChannel}
                  onOpenWorkspaceSettings={props.onOpenWorkspaceSettings}
                  agentsById={props.agentsById}
                  ownerAgentAvatarUrls={ownerAgentAvatarUrls}
                  actions={null}
                />
              </>
            ) : (
              <>
                <section className="ateam-project-tree" aria-label={t("ui.section.projects")}>
                  <div className="ateam-sidebar-section-heading">
                    <h2>{t("ui.section.projects")}</h2>
                    <button
                      type="button"
                      className="ateam-sidebar-icon focus-outline"
                      onClick={(event) => props.onCreateWorkspace(event.currentTarget)}
                      aria-label={t("chat.newProject")}
                      title={t("chat.newProject")}
                    >
                      <PlusIcon className="size-4" />
                    </button>
                  </div>
                  {renderWorkspaces(projectBranches)}
                  {props.workspacesLoading && props.workspaces.length === 0 && (
                    <SidebarRowsSkeleton label={t("chat.loadingProjects")} />
                  )}
                </section>
                <div className="ateam-private-chats">
                  <DirectMessagesGroup
                    selectedChannelId={props.selectedChannelId}
                    draftTarget={props.draftTarget}
                    agentHomes={agentSpaces}
                    agentsById={props.agentsById}
                    ownerAgentAvatarUrls={ownerAgentAvatarUrls}
                    onSelectChannel={props.onSelectChannel}
                    onCreateAgentChat={props.onCreateChannel}
                    onSelectDirectPair={props.onSelectDirectPair}
                    onSelectDirectDraft={props.onSelectDirectDraft}
                    onCompose={(event) => openDirect(event.currentTarget)}
                  />
                </div>
                <FavoritesGroup
                  selectedChannelId={props.selectedChannelId}
                  watchWorkspaceIds={watchWorkspaceIds}
                  onSelectConversation={(workspaceId, conversationId) =>
                    props.onSelectChannel(conversationId, workspaceId)
                  }
                  onSelectDirectPair={props.onSelectDirectPair}
                  hideEmpty
                />
              </>
            )}
          </nav>
          {!native.active && (
            <div className="ateam-chat-secondary">
              <AppDropdownMenu
                align="start"
                side="top"
                trigger={
                  <button
                    type="button"
                    className="studio-action focus-outline"
                    data-saved-or-archived-active={
                      props.savedActive || props.archivedActive || undefined
                    }
                  >
                    <BookmarkIcon className="size-4" />
                    <span>{t("chat.savedAndArchived")}</span>
                  </button>
                }
              >
                <AppDropdownMenuItem
                  icon={<BookmarkIcon className="size-4" />}
                  trailing={props.savedCount || undefined}
                  onSelect={props.onSelectSaved}
                >
                  {t("chat.saved")}
                </AppDropdownMenuItem>
                <AppDropdownMenuItem
                  icon={<ArchiveIcon className="size-4" />}
                  onSelect={props.onSelectArchived}
                >
                  {t("common.archived")}
                </AppDropdownMenuItem>
              </AppDropdownMenu>
            </div>
          )}
          {directOpen && (
            <DirectPickerDialog
              onClose={() => setDirectOpen(false)}
              restoreFocus={() => directTrigger.current?.focus({ preventScroll: true })}
            />
          )}
        </>
      }
    />
  );
});
