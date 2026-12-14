import { useEffect } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { AgentDto } from "@ateam/shared";
import { PlusIcon } from "@/icons";
import { AppContextMenu, AppContextMenuItem } from "@/components/menus/app-context-menu";
import { ConversationRowLayout, SidebarUnreadDot } from "@/components/layout/sidebar-shared";
import { RunSpinner } from "@/components/run-spinner";
import { WorkspaceIcon } from "@/components/workspace-icon";
import { messageUnreadByConversationQuery } from "@/features/channels/message-unread";
import { useViewerUser } from "@/features/session/hooks";
import { agentHomePrivateChannels } from "@/features/workspaces/home-grouping";
import {
  useArchiveChannel,
  useChannelsAcrossWorkspaces,
  useStarChannel,
  workspaceArchivedChannelsQueryKey,
  workspaceChannelsQueryKey,
  type ChannelListItem,
} from "@/features/workspaces/hooks";
import { agentHomeConversationTitle } from "@/features/workspaces/workspace-name";
import { canCreateAgentHomeConversation } from "@/features/workspaces/workspace-ownership";
import { onWsFrame, subscribeWsScope } from "@/lib/ws-client";
import { t } from "@/lib/i18n";
import { ChannelRowMenuItems } from "./channel-row-menu-items";
import type { WorkspaceItem } from "./workspaces-panel";

export interface AgentPrivateChatRow {
  home: WorkspaceItem;
  channel: ChannelListItem;
  label: string;
  unread: number;
}

export function useAgentPrivateChatRows(
  homes: readonly WorkspaceItem[],
  agentsById: ReadonlyMap<string, AgentDto> | undefined,
) {
  const workspaceIds = homes.map((home) => home.id);
  const workspaceKey = JSON.stringify(workspaceIds);
  const qc = useQueryClient();
  const directories = useChannelsAcrossWorkspaces(workspaceIds);
  const unreadQueries = useQueries({
    queries: workspaceIds.map(messageUnreadByConversationQuery),
  });

  useEffect(() => {
    const ids: string[] = JSON.parse(workspaceKey);
    const byScope = new Map(ids.map((id) => [`workspace:${id}`, id]));
    const subs = [...byScope.keys()].map(subscribeWsScope);
    const off = onWsFrame((frame) => {
      if (
        frame.type !== "snapshot_required" &&
        !(frame.type === "event" && frame.kind === "workspace_channels_changed")
      )
        return;
      const id = byScope.get(frame.scope);
      if (!id) return;
      void qc.invalidateQueries({ queryKey: workspaceChannelsQueryKey(id) });
      void qc.invalidateQueries({ queryKey: workspaceArchivedChannelsQueryKey(id) });
      void qc.invalidateQueries({ queryKey: ["archived-channels"] });
    });
    return () => {
      off();
      for (const sub of subs) sub.unsubscribe();
    };
  }, [qc, workspaceKey]);

  const rows: AgentPrivateChatRow[] = homes.flatMap((home, index) => {
    const directory = directories[index];
    if (!directory?.isSuccess) return [];
    const channels = agentHomePrivateChannels(home.id, directory.data);
    const owner = home.owner_agent_id ? agentsById?.get(home.owner_agent_id) : undefined;
    const unread = unreadQueries[index]?.data?.by_conversation ?? {};
    return channels.map((channel) => ({
      home,
      channel,
      label: agentHomeConversationTitle(home.name, channel.title, owner),
      unread: unread[channel.id] ?? 0,
    }));
  });
  const loading = directories.some((query) => query.isPending);
  const failed = directories.filter((query) => query.isError);
  return {
    rows,
    loading,
    failed: failed.length > 0,
    retry: () => {
      for (const query of failed) void query.refetch();
    },
  };
}

export function CreateAgentChatMenuItem({
  workspace,
  onCreate,
}: {
  workspace: Pick<WorkspaceItem, "owner_agent_id" | "owner_user_id">;
  onCreate: () => void;
}) {
  const viewer = useViewerUser().data;
  if (!canCreateAgentHomeConversation(workspace, viewer && "id" in viewer ? viewer.id : null))
    return null;
  return (
    <AppContextMenuItem icon={<PlusIcon className="size-3.5" />} onSelect={onCreate}>
      {t("chat.newAgentConversation")}
    </AppContextMenuItem>
  );
}

export function AgentPrivateChatListRow({
  row,
  selected,
  onSelect,
  onCreate,
  agentsById,
  ownerAgentAvatarUrls,
  running,
}: {
  row: AgentPrivateChatRow;
  selected: boolean;
  onSelect: () => void;
  onCreate?: () => void;
  agentsById?: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls?: ReadonlyMap<string, string | null>;
  /** An agent is working in this conversation right now. */
  running?: boolean;
}) {
  const { home, channel } = row;
  const star = useStarChannel(home.id);
  const archive = useArchiveChannel(home.id);
  return (
    <li data-agent-private-chat={channel.id}>
      <AppContextMenu
        trigger={
          <ConversationRowLayout selected={selected} column="nested" onSelect={onSelect}>
            <span className="flex size-5.5 shrink-0 items-center justify-center" aria-hidden>
              <WorkspaceIcon
                ownerAgentId={home.owner_agent_id}
                agentsById={agentsById}
                ownerAgentAvatarUrls={ownerAgentAvatarUrls}
              />
            </span>
            <span className="min-w-0 flex-1 truncate" title={row.label}>
              {row.label}
            </span>
            {running ? (
              <RunSpinner
                label={t("conversationShell.agentsRunning")}
                className="size-3 text-text-muted"
              />
            ) : null}
            <SidebarUnreadDot count={row.unread} />
          </ConversationRowLayout>
        }
      >
        {onCreate ? <CreateAgentChatMenuItem workspace={home} onCreate={onCreate} /> : null}
        <ChannelRowMenuItems
          channelId={channel.id}
          title={channel.title}
          rosterPolicy="fixed"
          isMember
          isArchived={false}
          starred={false}
          workspaceMuted={undefined}
          onStar={() => star.mutate({ channelId: channel.id, starred: true })}
          onArchive={() =>
            archive.mutate({ channelId: channel.id, workspaceId: home.id, archived: true })
          }
          archivePending={archive.isPending}
        />
      </AppContextMenu>
    </li>
  );
}
