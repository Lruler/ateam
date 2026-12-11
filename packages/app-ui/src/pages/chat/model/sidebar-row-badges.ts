import type {
  ChannelAttentionMode,
  ChannelAttentionModeRowDto,
  FavoriteRowDto,
} from "@silverhand/shared";
import { channelRowBadge, type RowBadge } from "@/features/attention/attention-mode";

/** Reveal and paint from the same badge verdict, including directed unread under mute. */
export function favoriteRowBadge(
  item: Pick<FavoriteRowDto, "roster_policy" | "unread_count">,
  attention: ChannelAttentionModeRowDto | undefined,
) {
  return channelRowBadge({
    effectiveMode: item.roster_policy === "open" ? attention?.effective_mode : "all",
    positionalUnread: item.unread_count ?? 0,
    directedUnread: attention?.directed_unread_count ?? 0,
  });
}

export function directRowBadge(unread: number) {
  return channelRowBadge({ effectiveMode: "all", positionalUnread: unread, directedUnread: 0 });
}

/** Browse-only channels carry no personal unread. A missing attention result
 * leaves the badge unknown until the server supplies its verdict. */
export function channelNodeBadge(
  channel: { is_member?: boolean; roster_policy: "open" | "fixed" },
  attention: ChannelAttentionModeRowDto | undefined,
  unreadCount: number,
): RowBadge | null {
  if (channel.is_member !== true) return null;
  const effectiveMode: ChannelAttentionMode | undefined =
    channel.roster_policy === "open" ? attention?.effective_mode : "all";
  return channelRowBadge({
    effectiveMode,
    positionalUnread: unreadCount,
    directedUnread: attention?.directed_unread_count ?? 0,
  });
}
