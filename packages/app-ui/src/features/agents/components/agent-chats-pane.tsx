import { AgentChatsSkeleton } from "./agent-loading";
/** Owner-authorized conversation discovery. Opening a row still requires
 * the viewer's membership in that conversation. */
import { useMemo, type JSX, type ReactNode } from "react";
import type { AgentAuditChatSummary, ConversationVisibility } from "@silverhand/shared";
import { ChannelIcon } from "@/components/channel-icon";
import { Button } from "@/components/ui/button";
import { ChevronLeftIcon, ChevronRightIcon } from "@/icons";
import {
  AuthorAvatarView,
  DeletedActorMarker,
} from "@/features/messages/components/author-avatar-view";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import {
  collectCounterpartAvatarSources,
  presentCounterpart,
  type CounterpartPresentation,
} from "@/features/direct-pairs/counterpart-presentation";
import { useDirectPairsList } from "@/features/direct-pairs/hooks";
import {
  useArchivedChannelsAcrossWorkspaces,
  useChannelsAcrossWorkspaces,
  useWorkspaces,
} from "@/features/workspaces/hooks";
import { useAgentAuditChats } from "../hooks/audit-hooks";
import {
  collectMemberConversationIds,
  decideAgentChatRowAccess,
  participationWorkspaceIds,
  viewerAuthoritiesSettled,
  type AgentChatBlockedReason,
  type AgentChatRowAccess,
  type ViewerParticipation,
} from "../model/audit-participation";
import { t } from "@/lib/i18n";

interface AgentChatsPaneProps {
  agentId: string;
  onBack?: () => void;
  /** Open a conversation the viewer takes part in, in the ordinary chat surface.
   *  Carries the placement (`workspaceId: null` = a `direct_pair`) because the two
   *  placements have two destinations. Optional like its sibling on the Activity
   *  pane: without it the list still reads, and no row is actionable. */
  onOpenChat?: (target: { conversationId: string; workspaceId: string | null }) => void;
}

export function AgentChatsPane({ agentId, onOpenChat, onBack }: AgentChatsPaneProps): JSX.Element {
  const chatsQuery = useAgentAuditChats(agentId, true);
  // Archived conversations are excluded from this list (shiki #task:2116): the
  // owner-audit endpoint returns them, but the Chats page shows only live lines.
  // Filtered once here so grouping, counts, avatar batch and the empty state all
  // speak of the same set.
  const chats = useMemo(
    () => chatsQuery.data?.chats.filter((c) => c.archived_at === null),
    [chatsQuery.data],
  );

  // Only the viewer's OWN workspaces that could hold one of these rows: a list
  // from a workspace they are not in would simply be refused. This query is an
  // authority in its own right — until it answers, no row can even be mapped to
  // a container.
  const workspacesQuery = useWorkspaces();
  const viewerWorkspaces = workspacesQuery.data;
  const workspaceIds = useMemo(
    () => participationWorkspaceIds(chats, viewerWorkspaces ?? []),
    [chats, viewerWorkspaces],
  );
  const activeLists = useChannelsAcrossWorkspaces(workspaceIds);
  const archivedLists = useArchivedChannelsAcrossWorkspaces(workspaceIds);
  const pairsQuery = useDirectPairsList();

  // Recomputed per render rather than memoised: `useQueries` hands back a fresh
  // array every time, so a dependency on it would be a lie that reads as a
  // guarantee. The inputs are two small id sets.
  //
  // A workspace counts as ANSWERED only when BOTH of its tables succeeded — a
  // conversation the viewer joined may sit in either one, so half an answer
  // cannot license "not a member".
  const channelLists = [...archivedLists, ...activeLists];
  const visibilityByChannel = new Map<string, ConversationVisibility>();
  for (const list of channelLists) {
    if (!list.isSuccess) continue;
    for (const channel of list.data) {
      if (channel.roster_policy === "open") visibilityByChannel.set(channel.id, channel.visibility);
    }
  }
  const participation: ViewerParticipation = {
    workspaces: viewerWorkspaces ?? null,
    resolvedWorkspaceIds: new Set(
      workspaceIds.filter((_, i) => activeLists[i]?.isSuccess && archivedLists[i]?.isSuccess),
    ),
    memberConversationIds: collectMemberConversationIds(channelLists.map((list) => list.data)),
    directPairIds: pairsQuery.data
      ? new Set(pairsQuery.data.direct_pairs.map((p) => p.conversation_id))
      : null,
  };
  // Settled, not successful, and covering EVERY authority — the workspace list
  // included. The rule (and the empty-fan-out trap it avoids) lives in the seam.
  const participationSettled = viewerAuthoritiesSettled({
    workspacesPending: workspacesQuery.isPending,
    pairsPending: pairsQuery.isPending,
    channelTablesPending: [...activeLists, ...archivedLists].map((q) => q.isPending),
  });

  // ONE avatar batch for the surface, over the counterpart set — the discipline
  // every author surface follows. Deleted counterparts fetch nothing.
  const { agents, users } = useMemo(
    () =>
      collectCounterpartAvatarSources(
        (chats ?? []).flatMap((c) => (c.placement_kind === "direct_pair" ? [c] : [])),
      ),
    [chats],
  );
  const agentAvatarUrls = useAgentAvatarObjectUrls(agents);
  const humanAvatarUrls = useUserAvatarObjectUrls(users);

  const loading = chatsQuery.isPending || !participationSettled;
  return (
    <div data-agent-chats className="agent-section-scroll" data-scroll-root>
      <div className="agent-detail-column space-y-5">
        {onBack && (
          <header className="flex min-w-0 items-center gap-2">
            <Button size="icon" variant="ghost" onClick={onBack} aria-label={t("common.back")}>
              <ChevronLeftIcon aria-hidden className="size-4" />
            </Button>
            <h2 className="text-base font-semibold">{t("agents.conversationRecords")}</h2>
          </header>
        )}
        {loading ? (
          <AgentChatsSkeleton />
        ) : chatsQuery.isError ? (
          <PaneNote>{t("agents.couldntLoadThisAgents")}</PaneNote>
        ) : !chats || chats.length === 0 ? (
          <PaneNote>{t("agents.thisAgentHasNo")}</PaneNote>
        ) : (
          groupAgentChats(chats).map((group) => (
            <section key={group.key}>
              <h3 className="mb-1 truncate px-1.5 text-xs font-medium text-text-secondary">
                {group.label}
              </h3>
              <ul>
                {group.chats.map((chat) => (
                  <ChatRow
                    key={chat.conversation_id}
                    chat={chat}
                    visibility={visibilityByChannel.get(chat.conversation_id)}
                    access={decideAgentChatRowAccess(chat, participation)}
                    agentAvatarUrls={agentAvatarUrls}
                    humanAvatarUrls={humanAvatarUrls}
                    onOpen={onOpenChat}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

interface AgentChatGroup {
  key: string;
  label: string;
  chats: AgentAuditChatSummary[];
}

/**
 * Group the audit list FLAT — one section per workspace, one for all direct
 * lines, no tree (shiki #task:2116「每个 workspace 是一个 group，agent space 是一个
 * group，所有的 DM 是一个 group。平铺即可」). An agent space needs no arm of its own: it
 * IS a workspace, so it falls out as its own section, labelled by its name —
 * which for an agent space is the bound agent's.
 *
 * Both the sections and their rows keep the list's SERVER order (`created_at`,
 * oldest first): a section takes the position of its first row, so the ordering
 * needs nothing beyond the response — no workspace directory, which the viewer
 * may not even have for a container they are not in. Direct lines go last: a
 * pair is not a container, so it is the one group that names no place.
 */
function groupAgentChats(chats: readonly AgentAuditChatSummary[]): AgentChatGroup[] {
  const byWorkspace = new Map<string, AgentChatGroup>();
  const directs: AgentAuditChatSummary[] = [];

  for (const chat of chats) {
    if (chat.placement_kind === "direct_pair") {
      directs.push(chat);
      continue;
    }
    const existing = byWorkspace.get(chat.workspace_id);
    if (existing) {
      existing.chats.push(chat);
      continue;
    }
    byWorkspace.set(chat.workspace_id, {
      key: `workspace:${chat.workspace_id}`,
      label: chat.workspace_name,
      chats: [chat],
    });
  }

  const groups = [...byWorkspace.values()];
  if (directs.length > 0) {
    groups.push({ key: "direct", label: t("agents.directMessages"), chats: directs });
  }
  return groups;
}

function PaneNote({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="py-6 text-sm text-text-muted" role="status">
      {children}
    </div>
  );
}

/** Why an inert row is inert. Short, and about the conversation rather than about
 *  permissions machinery — except that "we couldn't find out" must never be
 *  dressed up as "you're not in it": the second is a claim, the first is a
 *  temporary failure the viewer can retry by reopening the page. */
const blockedTitle = (): Record<AgentChatBlockedReason, string> => ({
  "not-a-participant": t("agents.youreNotInThis"),
  unverified: t("agents.couldntCheckYourAccess"),
});

/**
 * How one row names itself, derived in a SINGLE narrowing of the placement union:
 * the two arms don't share a name field — a workspace channel has a title, a
 * direct line is named by its counterpart. Keeping it in one place also keeps the
 * avatar/icon choice honest: `counterpart` is non-null exactly for the rows that
 * wear a face.
 *
 * No meta line: the container's name and "this is a direct line" are now the
 * GROUP's job (#task:2116), and repeating a section's label on every row inside it
 * is ink that carries no information.
 */
function describeChatRow(chat: AgentAuditChatSummary): {
  title: string;
  counterpart: CounterpartPresentation | null;
} {
  if (chat.placement_kind === "direct_pair") {
    const counterpart = presentCounterpart(chat.counterpart);
    return { title: counterpart.label, counterpart };
  }
  return { title: chat.title, counterpart: null };
}

/** Non-participating conversations stay visible to the Agent owner as static rows. */
function ChatRow({
  chat,
  visibility,
  access,
  agentAvatarUrls,
  humanAvatarUrls,
  onOpen,
}: {
  chat: AgentAuditChatSummary;
  visibility: ConversationVisibility | undefined;
  access: AgentChatRowAccess;
  agentAvatarUrls: ReadonlyMap<string, string | null>;
  humanAvatarUrls: ReadonlyMap<string, string | null>;
  onOpen?: (target: { conversationId: string; workspaceId: string | null }) => void;
}): JSX.Element {
  const { title, counterpart } = describeChatRow(chat);

  const body = (
    <>
      <span className="flex size-6 shrink-0 items-center justify-center text-text-muted">
        {counterpart ? (
          <AuthorAvatarView
            avatar={counterpart.avatar}
            size={20}
            label={counterpart.label}
            agentAvatarUrls={agentAvatarUrls}
            humanAvatarUrls={humanAvatarUrls}
          />
        ) : (
          <ChannelIcon variant="utility" density="sm" visibility={visibility} />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      {counterpart?.isDeleted ? (
        <span className="flex shrink-0 items-center">
          <DeletedActorMarker />
        </span>
      ) : null}
    </>
  );

  if (access.kind === "open" && onOpen) {
    return (
      <li>
        <button
          type="button"
          onClick={() =>
            onOpen({
              conversationId: access.conversationId,
              workspaceId: access.workspaceId,
            })
          }
          className="agent-audit-row text-text-primary focus-outline"
        >
          {body}
          <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-text-muted" />
        </button>
      </li>
    );
  }

  return (
    <li>
      <div
        className="agent-audit-row text-text-muted"
        title={access.kind === "blocked" ? blockedTitle()[access.reason] : undefined}
      >
        {body}
      </div>
    </li>
  );
}
