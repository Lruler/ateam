import { useMemo } from "react";
import { type ChannelAttentionModeRowDto } from "@ateam/shared";
import { useSortable } from "@dnd-kit/sortable";
import { ChannelRow } from "./channel-row";
import { AppContextMenu } from "@/components/menus/app-context-menu";
import { ChannelRowMenuItems } from "./channel-row-menu-items";
import { SidebarEmptyRow } from "@/components/layout/sidebar-shared";
import { SortModeMenu } from "@/components/layout/sort-mode-menu";
import {
  SortableGroup,
  animateLayoutChanges,
  sortableItemStyle,
} from "@/components/layout/list-drag-sort";
import { useListDragSort } from "@/features/workspaces/use-list-drag-sort";
import {
  useArchiveChannel,
  useChannelSortState,
  type ChannelListItem,
  type ChannelListPayload,
  useSetSortMode,
  useStarChannel,
} from "@/features/workspaces/hooks";
import { useMessageUnreadCounts } from "@/features/channels/message-unread";
import { useWorkspaceAttentionModes } from "@/features/attention/hooks";
import { channelNodeBadge } from "../model/sidebar-row-badges";
import { sortModeOf } from "@/lib/viewer-sort";
import { t } from "@/lib/i18n";
import { useViewerAgentRunStates } from "@/features/agents/model/use-viewer-agent-run-states";

export function ChannelSortMenu({ workspaceId }: { workspaceId: string }): JSX.Element {
  const { data: viewerSort } = useChannelSortState(workspaceId, true);
  const setSortMode = useSetSortMode();
  const listKey = `channels:${workspaceId}`;
  return (
    <SortModeMenu
      mode={sortModeOf(viewerSort)}
      onChange={(m) => setSortMode.mutate({ list_key: listKey, mode: m })}
    />
  );
}

interface WorkspaceChannelsProps {
  workspaceId: string;
  /** The conversation the tree is currently FILLing, or null. One id for the
   *  whole tree (the spec's single-highlight rule), so at most one row in one
   *  workspace can match. */
  selectedChannelId: string | null;
  onSelectChannel: (channelId: string, workspaceId: string) => void;
  directory: ChannelListPayload;
}

export function WorkspaceChannels({
  workspaceId,
  selectedChannelId,
  onSelectChannel,
  directory,
}: WorkspaceChannelsProps): JSX.Element {
  const { data: attentionModes } = useWorkspaceAttentionModes(workspaceId);
  const { data: unreadData } = useMessageUnreadCounts(workspaceId, true);
  const starChannel = useStarChannel(workspaceId);
  const archiveChannel = useArchiveChannel(workspaceId);
  const running = useViewerAgentRunStates();

  const attentionByChannel = useMemo(
    () => new Map((attentionModes?.channels ?? []).map((c) => [c.conversation_id, c])),
    [attentionModes],
  );

  const workspaceMuted = attentionModes?.muted;
  const unreadByChannel = unreadData?.by_conversation ?? {};

  const { orderedGroups, onReorder } = useListDragSort<"channels", ChannelListItem>({
    listKey: `channels:${workspaceId}`,
    groups: { channels: directory.items },
    viewerSort: directory.viewerSort,
    getId: (c) => c.id,
    getCreatedAt: (c) => c.created_at,
  });
  const ordered = orderedGroups.channels;

  if (ordered.length === 0) {
    return <SidebarEmptyRow>{t("chat.noChannels")}</SidebarEmptyRow>;
  }

  const rowProps = {
    selectedChannelId,
    onSelect: (channelId: string) => onSelectChannel(channelId, workspaceId),
    onStar: (channelId: string, starred: boolean) => starChannel.mutate({ channelId, starred }),
    onArchive: (channelId: string, archived: boolean) =>
      archiveChannel.mutate({ channelId, archived, workspaceId }),
    archivePending: archiveChannel.isPending,
    unreadByChannel,
    attentionByChannel,
    workspaceMuted,
    running,
  };

  return (
    <SortableGroup ids={ordered.map((c) => c.id)} onReorder={(next) => onReorder("channels", next)}>
      {ordered.map((channel) => (
        <SortableChannelItem key={channel.id} channel={channel} {...rowProps} />
      ))}
    </SortableGroup>
  );
}

interface RowChildProps {
  selectedChannelId: string | null;
  onSelect: (id: string) => void;
  onStar: (channelId: string, starred: boolean) => void;
  onArchive: (channelId: string, archived: boolean) => void;
  archivePending: boolean;
  unreadByChannel: Record<string, number>;
  /** This workspace's channel tiers, keyed by conversation id. Missing key ≡ the
   *  row has no tier of its own (a `dm_channel`, or the batch hasn't landed). */
  attentionByChannel: ReadonlyMap<string, ChannelAttentionModeRowDto>;
  /** The workspace suppressor, `undefined` until the tier batch resolves. Rows keep
   *  their own stored tier checked while it is on; only the resolved volume
   *  changes. */
  workspaceMuted: boolean | undefined;
  /** Conversations with an agent working right now, for the row glyph. */
  running: ReadonlySet<string>;
}

function SortableChannelItem({
  channel,
  selectedChannelId,
  onSelect,
  onStar,
  onArchive,
  archivePending,
  unreadByChannel,
  attentionByChannel,
  workspaceMuted,
  running,
}: { channel: ChannelListItem } & RowChildProps): JSX.Element {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({
    id: channel.id,
    animateLayoutChanges,
  });
  return (
    <li
      ref={setNodeRef}
      data-sidebar-sort-dragging={isDragging || undefined}
      style={sortableItemStyle({ transform, transition, isDragging })}
      className="touch-manipulation"
      {...attributes}
      {...listeners}
    >
      <WorkspaceChannelRow
        channel={channel}
        selected={channel.id === selectedChannelId}
        onClick={() => onSelect(channel.id)}
        onStar={onStar}
        onArchive={onArchive}
        archivePending={archivePending}
        unreadCount={unreadByChannel[channel.id] ?? 0}
        attention={attentionByChannel.get(channel.id)}
        workspaceMuted={workspaceMuted}
        running={running.has(channel.id)}
        draggable
      />
    </li>
  );
}

function WorkspaceChannelRow({
  channel,
  selected,
  onClick,
  onStar,
  onArchive,
  archivePending,
  unreadCount,
  attention,
  workspaceMuted,
  running,
  draggable,
}: {
  channel: ChannelListItem;
  selected: boolean;
  onClick: () => void;
  onStar: (channelId: string, starred: boolean) => void;
  onArchive: (channelId: string, archived: boolean) => void;
  archivePending: boolean;
  unreadCount: number;
  attention?: ChannelAttentionModeRowDto;
  workspaceMuted: boolean | undefined;
  running: boolean;
  draggable?: boolean;
}): JSX.Element {
  const isArchived = channel.archived_at !== null;

  const badge = channelNodeBadge(channel, attention, unreadCount);

  const isSilenced = attention?.mode === "mute";

  const row = (
    <ChannelRow
      selected={selected}
      column="nested"
      draggable={draggable}
      onSelect={onClick}
      channelTitle={channel.title}
      visibility={channel.roster_policy === "open" ? channel.visibility : undefined}
      muted={isSilenced}
      badge={badge}
      running={running}
    />
  );

  return (
    <AppContextMenu trigger={row}>
      <ChannelRowMenuItems
        channelId={channel.id}
        title={channel.title}
        rosterPolicy={channel.roster_policy}
        isMember={channel.is_member === true}
        isArchived={isArchived}
        starred={false}
        attention={attention}
        workspaceMuted={workspaceMuted}
        onStar={() => onStar(channel.id, true)}
        onArchive={() => onArchive(channel.id, !isArchived)}
        archivePending={archivePending}
      />
    </AppContextMenu>
  );
}
