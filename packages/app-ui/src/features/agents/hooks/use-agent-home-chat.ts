import {
  useChannelsForWorkspace,
  useWorkspaces,
  type ChannelListItem,
  type WorkspaceListItem,
} from "@/features/workspaces/hooks";
import { agentHomePrivateChannels } from "@/features/workspaces/home-grouping";

type HomeChatWorkspace = Pick<WorkspaceListItem, "id" | "dm_channel_ids">;
type HomeChatChannel = Pick<
  ChannelListItem,
  | "id"
  | "workspace_id"
  | "placement_kind"
  | "roster_policy"
  | "visibility"
  | "closed_at"
  | "archived_at"
  | "is_member"
>;

/** Select the first open private chat the viewer has joined, in Agent Space order. */
export function agentHomeChat(home: HomeChatWorkspace, channels: readonly HomeChatChannel[]) {
  const available = agentHomePrivateChannels(home.id, channels);
  for (const conversationId of home.dm_channel_ids) {
    if (available.some((channel) => channel.id === conversationId && channel.closed_at === null)) {
      return { conversationId, workspaceId: home.id };
    }
  }
  return null;
}

export function useAgentHomeChat(agentId: string | null) {
  const homes = useWorkspaces({ enabled: agentId !== null });
  const home =
    agentId === null
      ? undefined
      : homes.data?.find(
          (workspace) => workspace.owner_agent_id === agentId && workspace.archived_at === null,
        );
  const channels = useChannelsForWorkspace(home?.id ?? null, !!home);
  const chat =
    home && !homes.isError && channels.data && !channels.isError
      ? agentHomeChat(home, channels.data)
      : null;
  const pending = agentId !== null && (homes.isPending || (!!home && channels.isPending));
  return { chat, pending, home: homes.isError ? undefined : home };
}
