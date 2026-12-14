import type { ChannelListItem, ChannelListPayload } from "./hooks";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";

/** Whether an item is starred — the one predicate the projections turn on. */
export function isStarredAt(starredAt: number | null | undefined): boolean {
  return starredAt !== null && starredAt !== undefined;
}

interface RailWorkspaceItem {
  id: string;
  owner_agent_id: string | null;
  archived?: boolean;
}

declare const FAVORITES_WATCH_SCOPE: unique symbol;

/**
 * The STARRED freshness scope, as a NOMINAL type (#task:1889, @Cindy MUST FIX).
 *
 * `FavoritesGroup.watchWorkspaceIds` takes this and nothing else, and the ONLY
 * value of it is `partitionRailWorkspaces().allVisibleIds`. That is the fence:
 * re-deriving the scope from a projection — `homeAgentSpaces.concat(homeRegular).map(w =>
 * w.id)`, or the favorites rows' own `workspace_id`s — produces a plain
 * `string[]` and fails typecheck at the call site. The earlier claim that this
 * was already unrepresentable was wrong: the shape was structurally identical, so
 * the wrong wiring compiled and every test stayed green (@Cindy proved it by
 * doing exactly that substitution). A brand is what actually makes the two
 * distinguishable.
 *
 * Why the scope must be the raw set: it has to stay armed for a workspace with
 * NOTHING visible in the tree — that is precisely where a hidden star waits, and
 * where a restore arrives. Any projection has already dropped those rows.
 */
export type FavoritesWatchScope = readonly string[] & {
  readonly [FAVORITES_WATCH_SCOPE]: true;
};

/**
 * Partition the rail's workspaces into the home hard groups by OWNERSHIP. Archived rows
 * are DROPPED, not returned: since #task:1889 the merged tree has no ARCHIVED group
 * at all — the top-level `Archived` page (#task:1890) is the single archive index —
 * so an archived workspace is simply not part of the home tree; everything else is
 * returned. The input order is preserved within each group, so an upstream sort
 * still holds.
 *
 * `allVisibleIds` is the RAW input's id set — every workspace the viewer can see,
 * archived INCLUDED, and deliberately NOT `agentSpaces ∪ regular`. It is the scope set for
 * viewer-local projections that must stay armed for a workspace holding nothing
 * visible (STARRED's `useFavorites`, #task:1889): a parent with zero visible rows
 * is exactly the one whose hidden star is waiting to be restored, and an archived
 * parent is exactly where a restore arrives. It is returned from HERE, beside the
 * projections, and typed `FavoritesWatchScope` (above) so a projection-derived
 * substitute cannot reach the consumer.
 */
export function partitionRailWorkspaces<T extends RailWorkspaceItem>(
  items: readonly T[],
): { agentSpaces: T[]; regular: T[]; allVisibleIds: FavoritesWatchScope } {
  const agentSpaces: T[] = [];
  const regular: T[] = [];
  const allVisibleIds: string[] = [];
  for (const w of items) {
    allVisibleIds.push(w.id);
    if (w.archived) continue;
    if (isAgentSpace(w)) agentSpaces.push(w);
    else regular.push(w);
  }
  // The one place the brand is minted — it asserts provenance (raw input set),
  // which no runtime check can express.
  return { agentSpaces, regular, allVisibleIds: allVisibleIds as unknown as FavoritesWatchScope };
}

/** STARRED owns its rows. The project badge and its expanded list use the same
 * viewer-visible directory, before the user's display order is applied. */
export function sidebarChannelDirectory({
  items,
  viewerSort,
}: ChannelListPayload): ChannelListPayload {
  const starred = new Set(
    viewerSort.entries
      .filter((entry) => isStarredAt(entry.starred_at))
      .map((entry) => entry.entity_id),
  );
  return { items: items.filter((channel) => !starred.has(channel.id)), viewerSort };
}

export function collapsedRevealRows<T>(
  items: readonly T[],
  opts: {
    pokeUnread: boolean;
    isSelected: (item: T) => boolean;
    isLoud: (item: T) => boolean;
  },
): T[] {
  return items.filter((c) => opts.isSelected(c) || (opts.pokeUnread && opts.isLoud(c)));
}

/** Agent-owned conversations keep their workspace route and appear as private
 * chats only for members of the actual fixed, private conversation. */
export function agentHomePrivateChannels<
  T extends Pick<
    ChannelListItem,
    "workspace_id" | "placement_kind" | "roster_policy" | "visibility" | "is_member" | "archived_at"
  >,
>(workspaceId: string, channels: readonly T[]): T[] {
  return channels.filter(
    (channel) =>
      channel.workspace_id === workspaceId &&
      channel.placement_kind === "workspace" &&
      channel.roster_policy === "fixed" &&
      channel.visibility === "private" &&
      channel.archived_at === null &&
      channel.is_member === true,
  );
}
