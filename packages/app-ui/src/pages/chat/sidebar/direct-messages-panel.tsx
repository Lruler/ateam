import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import { forwardRef, useMemo, type HTMLAttributes, type MouseEvent } from "react";
import type { AgentDto, DirectPairCounterpart } from "@ateam/shared";
import { DirectMessageIcon, PlusIcon, StarIcon, TaskIcon } from "@/icons";
import { AppContextMenu, AppContextMenuItem } from "@/components/menus/app-context-menu";
import {
  starredConversationIds,
  useFavoritesList,
  useStarDirectPair,
} from "@/features/workspaces/favorites";
import { cn } from "@/lib/cn";
import { routes, useNavActions } from "@/router";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import { useDraftCounterpart } from "@/features/direct-pairs/use-draft-counterpart";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import {
  AuthorAvatarView,
  DeletedActorMarker,
} from "@/features/messages/components/author-avatar-view";
import { useDirectPairsList } from "@/features/direct-pairs/hooks";
import {
  collectCounterpartAvatarSources,
  presentCounterpart,
} from "@/features/direct-pairs/counterpart-presentation";
import { mergeDirectLineRows, type DirectLineRow } from "@/features/direct-pairs/direct-line-rows";
import { directRowBadge } from "../model/sidebar-row-badges";
import {
  ConversationRowLayout,
  SidebarSection,
  SidebarUnreadDot,
} from "../../../components/layout/sidebar-shared";
import { t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import type { WorkspaceItem } from "./workspaces-panel";
import { AgentPrivateChatListRow, useAgentPrivateChatRows } from "./agent-private-chats";
import { useViewerAgentRunStates } from "@/features/agents/model/use-viewer-agent-run-states";
import { RunSpinner } from "@/components/run-spinner";

export function DirectMessagesGroup(props: {
  /** The open conversation — the ONLY thing that highlights a row here. */
  selectedChannelId: string | null;
  /** The participant whose pre-mint draft pane is open, if any. Nothing about it is
   *  stored: it comes from the route and leaves with it. */
  draftTarget?: DirectMessageTarget | null;
  /** Open a pair. Takes no workspace: there is none, and that is the point. */
  onSelectDirectPair: (conversationId: string) => void;
  /** Re-open the draft pane — the transient row's only action. */
  onSelectDirectDraft?: (target: DirectMessageTarget) => void;
  onCompose?: (event: MouseEvent<HTMLButtonElement>) => void;
  agentHomes?: readonly WorkspaceItem[];
  agentsById?: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls?: ReadonlyMap<string, string | null>;
  onSelectChannel?: (channelId: string, workspaceId: string) => void;
  onCreateAgentChat?: (workspaceId: string) => void;
}): JSX.Element | null {
  const pairsQuery = useDirectPairsList();
  const favorites = useFavoritesList();
  const starred = useMemo(() => starredConversationIds(favorites.data), [favorites.data]);
  const homeChats = useAgentPrivateChatRows(props.agentHomes ?? [], props.agentsById);
  const running = useViewerAgentRunStates();
  // A starred pair moves to STARRED, like a starred channel leaves its parent.
  const pairs = useMemo(
    () => (pairsQuery.data?.direct_pairs ?? []).filter((p) => !starred.has(p.conversation_id)),
    [pairsQuery.data, starred],
  );
  const target = props.draftTarget ?? null;
  const { counterpart } = useDraftCounterpart(target);
  const draft = useMemo(
    () => (target && counterpart ? { target, counterpart } : null),
    [target, counterpart],
  );
  // Merging, ordering and selection are ONE pure decision (`mergeDirectLineRows`),
  // so this component only paints what it is handed.
  const rows = useMemo(
    () =>
      mergeDirectLineRows({
        pairs,
        draft,
        selectedConversationId: props.selectedChannelId,
        showUnsentDraft: false,
      }),
    [pairs, draft, props.selectedChannelId],
  );
  const pairIds = new Set(rows.map((row) => row.key));
  const privateChats = props.onSelectChannel
    ? homeChats.rows.filter(({ channel }) => !starred.has(channel.id) && !pairIds.has(channel.id))
    : [];
  const count = rows.length + privateChats.length;

  // ONE avatar batch for the section, over the counterpart set of the rows that
  // are actually rendered — the same discipline every author surface follows (a
  // leaf row never fetches its own blob). Deleted counterparts contribute nothing
  // and fetch nothing.
  const { agents, users } = useMemo(() => collectCounterpartAvatarSources(rows), [rows]);
  const agentAvatarUrls = useAgentAvatarObjectUrls(agents);
  const humanAvatarUrls = useUserAvatarObjectUrls(users);

  return (
    <SidebarSection
      label={t(props.onCompose ? "chat.privateChats" : "chat.directMessages")}
      labelClassName="text-xs"
      icon={props.onCompose ? undefined : <DirectMessageIcon className="size-3.5" />}
      actionAlwaysVisible
      action={
        props.onCompose && (
          <button
            type="button"
            className="ateam-sidebar-icon focus-outline"
            aria-label={t("chat.startDirectMessage")}
            title={t("chat.startDirectMessage")}
            onClick={props.onCompose}
          >
            <PlusIcon className="size-4" />
          </button>
        )
      }
      // The count is the number of lines the section shows, draft included —
      // a count that disagreed with the visible rows would read as a bug.
      count={count || undefined}
      hasUnread={rows.some((row) => row.unread > 0) || privateChats.some((row) => row.unread > 0)}
      collapsible
      defaultExpanded
      persistId="direct-messages"
    >
      {count === 0 && (pairsQuery.isLoading || homeChats.loading) ? (
        <li>
          <SidebarRowsSkeleton label={t("chat.loadingDirectMessages")} nested />
        </li>
      ) : null}
      {rows.map((row) => (
        <li key={row.key}>
          <DirectMessageRow
            row={row}
            running={row.kind === "pair" && running.has(row.conversationId)}
            agentAvatarUrls={agentAvatarUrls}
            humanAvatarUrls={humanAvatarUrls}
            onSelectDirectPair={props.onSelectDirectPair}
            onSelectDirectDraft={props.onSelectDirectDraft}
          />
        </li>
      ))}
      {privateChats.map((row) => (
        <AgentPrivateChatListRow
          key={row.channel.id}
          row={row}
          selected={props.selectedChannelId === row.channel.id}
          agentsById={props.agentsById}
          ownerAgentAvatarUrls={props.ownerAgentAvatarUrls}
          running={running.has(row.channel.id)}
          onSelect={() => props.onSelectChannel?.(row.channel.id, row.home.id)}
          onCreate={
            props.onCreateAgentChat ? () => props.onCreateAgentChat?.(row.home.id) : undefined
          }
        />
      ))}
      {homeChats.failed ? (
        <li className="flex items-center gap-1 px-3 text-xs text-text-muted" role="status">
          {t("chat.channelsFailed")}
          <Button size="sm" variant="ghost" onClick={homeChats.retry}>
            {t("common.retry")}
          </Button>
        </li>
      ) : null}
    </SidebarSection>
  );
}

/** One line's row. The counterpart IS the row: its avatar, its name, and — when the
 *  principal is gone — the same quiet deleted marker a byline shows, which is also
 *  the ONLY on-row explanation for the pane's read-only composer.
 *
 *  A pair and a draft differ in exactly one thing — WHAT opening it navigates to —
 *  so they share one component instead of a second row species with its own
 *  painting. */
function DirectMessageRow({
  row,
  running,
  agentAvatarUrls,
  humanAvatarUrls,
  onSelectDirectPair,
  onSelectDirectDraft,
}: {
  row: DirectLineRow;
  running: boolean;
  agentAvatarUrls: ReadonlyMap<string, string | null>;
  humanAvatarUrls: ReadonlyMap<string, string | null>;
  onSelectDirectPair: (conversationId: string) => void;
  onSelectDirectDraft?: (target: DirectMessageTarget) => void;
}): JSX.Element {
  const face = (
    <DirectLineRowView
      counterpart={row.counterpart}
      unread={row.unread}
      selected={row.selected}
      running={running}
      agentAvatarUrls={agentAvatarUrls}
      humanAvatarUrls={humanAvatarUrls}
      onSelect={() => {
        // A draft row stays on the draft even when a pair for the same agent
        // exists: that is what makes it one row instead of two.
        if (row.kind === "draft") {
          onSelectDirectDraft?.(row.target);
          return;
        }
        onSelectDirectPair(row.conversationId);
      }}
    />
  );
  if (row.kind === "draft") return face;
  return (
    <AppContextMenu trigger={face}>
      <DirectPairTasksMenuItem conversationId={row.conversationId} />
      <DirectPairStarMenuItem conversationId={row.conversationId} starred={false} />
    </AppContextMenu>
  );
}

export function DirectPairTasksMenuItem({
  conversationId,
}: {
  conversationId: string;
}): JSX.Element {
  const nav = useNavActions();
  return (
    <AppContextMenuItem
      icon={<TaskIcon className="size-3.5" />}
      onSelect={() => nav.go(routes.tasks({ directConversationId: conversationId }))}
    >
      {t("taskPage.viewConversationTasks")}
    </AppContextMenuItem>
  );
}

/** The Star / Unstar item of a direct pair's row menu. */
export function DirectPairStarMenuItem(props: {
  conversationId: string;
  starred: boolean;
}): JSX.Element {
  const star = useStarDirectPair();
  return (
    <AppContextMenuItem
      icon={<StarIcon className={"size-3.5" + (props.starred ? " fill-current" : "")} />}
      onSelect={() =>
        star.mutate({ conversationId: props.conversationId, starred: !props.starred })
      }
    >
      {props.starred ? t("chat.unstar") : t("chat.star")}
    </AppContextMenuItem>
  );
}

/** A direct line's sidebar face, shared by DIRECT MESSAGES and STARRED. Forwards
 *  its ref and extra props so it can be a context-menu trigger. */
export const DirectLineRowView = forwardRef<
  HTMLDivElement,
  Omit<HTMLAttributes<HTMLDivElement>, "children" | "onSelect" | "title"> & {
    counterpart: DirectPairCounterpart;
    unread: number;
    selected: boolean;
    draggable?: boolean;
    agentAvatarUrls: ReadonlyMap<string, string | null>;
    humanAvatarUrls: ReadonlyMap<string, string | null>;
    /** An agent is working in this conversation right now. */
    running?: boolean;
    onSelect: () => void;
  }
>(function DirectLineRowView(
  { counterpart: raw, unread, running, agentAvatarUrls, humanAvatarUrls, ...layout },
  ref,
): JSX.Element {
  // The label is also the pane's title, and both must come from the same
  // presentation rule (see `presentCounterpart`) — so the draft row's face and
  // name are already the ones the minted pair will wear.
  const counterpart = presentCounterpart(raw);
  const badge = directRowBadge(unread);

  return (
    <ConversationRowLayout ref={ref} column="nested" {...layout}>
      <div className="flex size-5.5 shrink-0 items-center justify-center">
        <AuthorAvatarView
          avatar={counterpart.avatar}
          size={16}
          label={counterpart.label}
          agentAvatarUrls={agentAvatarUrls}
          humanAvatarUrls={humanAvatarUrls}
        />
      </div>
      <span className={cn("min-w-0 truncate", layout.selected && "font-medium")}>
        {counterpart.label}
      </span>
      {running ? (
        <RunSpinner
          label={t("conversationShell.agentsRunning")}
          className="ml-auto size-3 text-text-muted"
        />
      ) : null}
      {counterpart.isDeleted ? (
        <span className="flex shrink-0 items-center">
          <DeletedActorMarker />
        </span>
      ) : null}
      {badge ? (
        <SidebarUnreadDot count={badge.count} tier={badge.tier} className="ml-auto" />
      ) : null}
    </ConversationRowLayout>
  );
});
