import * as Popover from "@radix-ui/react-popover";
import { useInView } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentDto } from "@ateam/shared";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderOpenIcon,
  LeaveIcon,
  MoreVerticalIcon,
  PlusIcon,
  SettingsIcon,
  TaskIcon,
} from "@/icons";
import { Button } from "@/components/ui/button";
import { WorkspaceIcon } from "@/components/workspace-icon";
import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";

import {
  SidebarSectionHeader,
  SidebarBranchLayout,
  MutedMarker,
  useSidebarSectionExpanded,
} from "../../../components/layout/sidebar-shared";
import { WorkspaceChannels } from "./workspace-channels";
import { WorkspaceContextMenu } from "./workspace-context-menu";
import { agentSpaceRecognitionName } from "@/features/workspaces/workspace-name";
import { sidebarChannelDirectory } from "@/features/workspaces/home-grouping";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { useWorkspaceChannelDirectory, useWorkspaceMemberLists } from "@/features/workspaces/hooks";
import { canLeaveWorkspace } from "@/features/workspaces/workspace-permissions";
import { LeaveWorkspaceConfirmDialog } from "@/features/workspaces/leave-workspace-confirm-dialog";
import { t } from "@/lib/i18n";

export interface WorkspaceItem {
  id: string;
  name: string;
  /** The agent that owns this container, or `null` for a people-owned workspace.
   *  The rail's only spelling of the distinction (#task:2078): classify through
   *  `isAgentSpace`, read the id itself only to resolve the owner's avatar. */
  owner_agent_id: string | null;
  owner_user_id?: string | null;
  /** The viewer's unread roll-up for this workspace, after notification preferences. */
  unread?: number;
  /** True when the viewer has muted this workspace — drives the persistent
   *  `MutedMarker`. Read from the attention roll-up's `muted_workspace_ids`, the
   *  same carrier as `unread`, so the row can never disagree with itself about
   *  one workspace (#task:1870 / #task:1877). Never true for an agent space
   *  (structurally un-mutable). */
  muted?: boolean;
  /** True for soft-archived workspaces. Since #task:1889 an archived workspace is
   *  NOT in this tree at all — the top-level `Archived` page (#task:1890) is the
   *  single archive index. */
  archived?: boolean;
  /** Creation time — stable fallback/tiebreak for the viewer sort modes
   *  (#task:1146). */
  created_at: number;
}

/** Per-row context shared by every entry point so a row is the SAME component
 *  regardless of where it is rendered (one entity, one shape). */
interface RailRowContext {
  selectedChannelId: string | null;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  onCreateChannel: (workspaceId: string) => void;
  onOpenProject: (workspaceId: string) => void;
  onOpenProjectTasks: (workspaceId: string) => void;
  onOpenWorkspaceSettings: (workspaceId: string) => void;
  agentsById?: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls: ReadonlyMap<string, string | null>;
}

function rowIconFor(workspace: WorkspaceItem, ctx: RailRowContext): JSX.Element {
  return (
    <WorkspaceIcon
      ownerAgentId={workspace.owner_agent_id}
      agentsById={ctx.agentsById}
      ownerAgentAvatarUrls={ctx.ownerAgentAvatarUrls}
    />
  );
}

function workspaceRowTitle(workspace: WorkspaceItem, ctx: RailRowContext): string {
  const ownerAgent = workspace.owner_agent_id
    ? ctx.agentsById?.get(workspace.owner_agent_id)
    : undefined;
  return isAgentSpace(workspace)
    ? agentSpaceRecognitionName(workspace.name, ownerAgent)
    : workspace.name;
}

function WorkspaceRow({
  openLabel,
  icon,
  title,
  count,
  hasUnread,
  expanded,
  onToggle,
  muted,
  children,
}: {
  openLabel?: () => void;
  icon: ReactNode;
  title: string;
  count?: number;
  hasUnread: boolean;
  expanded: boolean;
  onToggle?: () => void;
  muted?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <SidebarSectionHeader
      label={title}
      openLabel={openLabel}
      labelClassName="text-xs"
      count={count}
      hasUnread={hasUnread}
      collapseIcon={
        icon
          ? undefined
          : (open) => {
              const Icon = open ? FolderOpenIcon : FolderIcon;
              const glyph = <Icon aria-hidden className="size-3.5 shrink-0 text-text-muted" />;
              return openLabel ? (
                <button
                  type="button"
                  className="focus-outline"
                  aria-label={title}
                  aria-expanded={expanded}
                  onClick={onToggle}
                >
                  {glyph}
                </button>
              ) : (
                glyph
              );
            }
      }
      collapsible={!!onToggle}
      expanded={expanded}
      onToggle={onToggle}
      leading={icon ?? undefined}
      trailing={
        <>
          {muted && <MutedMarker />}
          {onToggle && openLabel && (
            <button
              type="button"
              aria-label={title}
              aria-expanded={expanded}
              onClick={onToggle}
              className="focus-outline"
            >
              {expanded ? (
                <ChevronDownIcon aria-hidden className="ateam-project-caret" />
              ) : (
                <ChevronRightIcon aria-hidden className="ateam-project-caret" />
              )}
            </button>
          )}
          {onToggle &&
            !openLabel &&
            (expanded ? (
              <ChevronDownIcon aria-hidden className="ateam-project-caret" />
            ) : (
              <ChevronRightIcon aria-hidden className="ateam-project-caret" />
            ))}
        </>
      }
      actionAlwaysVisible
      action={children}
    />
  );
}

export function WorkspaceBranch({
  workspace,
  ctx,
  active = false,
}: {
  workspace: WorkspaceItem;
  ctx: RailRowContext;
  active?: boolean;
}): JSX.Element {
  const [expanded, toggleExpanded] = useSidebarSectionExpanded(`ws.${workspace.id}`, active);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current && !expanded) toggleExpanded();
    wasActive.current = active;
  }, [active, expanded, toggleExpanded]);
  const sectionRef = useRef<HTMLElement>(null);
  // Read a collapsed project's count on its first appearance. After that the
  // same directory stays live for changes to channels, membership and stars.
  const seen = useInView(sectionRef, { once: true, margin: "80px 0px" });
  const directory = useWorkspaceChannelDirectory(
    workspace.id,
    expanded || seen,
    sidebarChannelDirectory,
  );

  return (
    <SidebarBranchLayout
      sectionRef={sectionRef}
      header={
        <WorkspaceHeaderRow
          workspace={workspace}
          ctx={ctx}
          expanded={expanded}
          count={directory.isSuccess ? directory.data.items.length : undefined}
          onToggle={toggleExpanded}
        />
      }
    >
      {expanded &&
        (directory.isSuccess ? (
          <WorkspaceChannels
            workspaceId={workspace.id}
            directory={directory.data}
            selectedChannelId={ctx.selectedChannelId}
            onSelectChannel={ctx.onSelectChannel}
          />
        ) : directory.isError ? (
          <li className="flex items-center gap-1 px-3 text-xs text-text-muted" role="status">
            {t("chat.channelsFailed")}
            <Button size="sm" variant="ghost" onClick={() => void directory.refetch()}>
              {t("common.retry")}
            </Button>
          </li>
        ) : (
          <li>
            <SidebarRowsSkeleton label={t("chat.loadingChannels")} nested />
          </li>
        ))}
    </SidebarBranchLayout>
  );
}

function WorkspaceHeaderRow({
  workspace,
  ctx,
  expanded,
  count,
  onToggle,
}: {
  workspace: WorkspaceItem;
  ctx: RailRowContext;
  expanded: boolean;
  count?: number;
  onToggle?: () => void;
}): JSX.Element {
  const title = workspaceRowTitle(workspace, ctx);
  const icon = isAgentSpace(workspace) ? rowIconFor(workspace, ctx) : null;
  const unread = workspace.unread;

  const hasWorkspaceControls = !isAgentSpace(workspace) && !workspace.archived;

  const row = (
    <WorkspaceRow
      openLabel={
        hasWorkspaceControls
          ? () => {
              if (!expanded) onToggle?.();
              ctx.onOpenProject(workspace.id);
            }
          : undefined
      }
      icon={icon}
      title={title}
      count={count}
      hasUnread={(unread ?? 0) > 0}
      expanded={expanded}
      onToggle={onToggle}
      muted={workspace.muted}
    >
      <span className="ateam-project-actions">
        <button
          type="button"
          className="ateam-sidebar-icon focus-outline"
          aria-label={t("chat.createChannelIn", { name: title })}
          title={t("chat.createChannelIn", { name: title })}
          onClick={() => ctx.onCreateChannel(workspace.id)}
        >
          <PlusIcon className="size-3.5" />
        </button>
        {hasWorkspaceControls && (
          <WorkspaceActions
            title={title}
            onOpenProject={() => ctx.onOpenProject(workspace.id)}
            onOpenProjectTasks={() => ctx.onOpenProjectTasks(workspace.id)}
            onSettings={() => ctx.onOpenWorkspaceSettings(workspace.id)}
            leaveWorkspace={{ id: workspace.id, name: workspace.name }}
          />
        )}
      </span>
    </WorkspaceRow>
  );

  return (
    <WorkspaceContextMenu
      trigger={
        <div className="ateam-project-row group/wsbranch" data-project-branch={workspace.id}>
          {row}
        </div>
      }
      muteWorkspaceId={canMuteWorkspace(workspace) ? workspace.id : null}
      leaveWorkspace={
        canLeaveWorkspaceRow(workspace) ? { id: workspace.id, name: workspace.name } : null
      }
    />
  );
}

function canMuteWorkspace(workspace: WorkspaceItem): boolean {
  return !isAgentSpace(workspace) && !workspace.archived;
}

function canLeaveWorkspaceRow(workspace: WorkspaceItem): boolean {
  return !isAgentSpace(workspace) && !workspace.archived;
}

function WorkspaceActions({
  title,
  onOpenProject,
  onOpenProjectTasks,
  onSettings,
  leaveWorkspace,
}: {
  title: string;
  onOpenProject: () => void;
  onOpenProjectTasks: () => void;
  onSettings?: () => void;
  leaveWorkspace: { id: string; name: string } | null;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="ateam-sidebar-icon h-6 w-6"
            aria-label={t("chat.actionsFor", { name: title })}
            title={t("chat.actionsFor", { name: title })}
          >
            <MoreVerticalIcon className="size-3.5" />
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={4}
            data-popover-frame="menu"
            className="z-(--z-dialog) min-w-40 bg-bg-floating p-1 shadow-popover"
          >
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
              onClick={() => {
                setOpen(false);
                onOpenProject();
              }}
            >
              <FolderOpenIcon className="size-3.5" />
              {t("teamWork.projectOpen")}
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
              onClick={() => {
                setOpen(false);
                onOpenProjectTasks();
              }}
            >
              <TaskIcon className="size-3.5" />
              {t("ui.projectTasks")}
            </button>
            {onSettings ? (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
                onClick={() => {
                  setOpen(false);
                  onSettings();
                }}
              >
                <SettingsIcon className="size-3.5" />
                {t("chat.settings")}
              </button>
            ) : null}
            {leaveWorkspace ? (
              <LeaveWorkspaceActionItem
                workspaceId={leaveWorkspace.id}
                onSelect={() => {
                  setOpen(false);
                  setConfirmingLeave(true);
                }}
              />
            ) : null}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {leaveWorkspace ? (
        <LeaveWorkspaceConfirmDialog
          open={confirmingLeave}
          onOpenChange={setConfirmingLeave}
          workspaceId={leaveWorkspace.id}
          workspaceName={leaveWorkspace.name}
        />
      ) : null}
    </>
  );
}

/** Hidden for the owner, whose exit is Delete, and while the role is loading. */
function LeaveWorkspaceActionItem({
  workspaceId,
  onSelect,
}: {
  workspaceId: string;
  onSelect: () => void;
}): JSX.Element | null {
  const { data } = useWorkspaceMemberLists(workspaceId);
  if (!canLeaveWorkspace(data?.viewerRole ?? null)) {
    return null;
  }

  return (
    <>
      <div className="my-1 h-px bg-border-subtle/60" />
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-(--floating-item-radius) px-2 py-1.5 text-left text-xs text-text-primary hover:bg-bg-hover"
        onClick={onSelect}
      >
        <LeaveIcon className="size-3.5" />
        {t("chat.leaveProject")}
      </button>
    </>
  );
}
