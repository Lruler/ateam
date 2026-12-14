import { useListReadingPosition } from "@/navigation/view-memory";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";
import { useMemo, useState } from "react";
import {
  BellIcon,
  CheckAllIcon,
  CheckIcon,
  InboxIcon,
  MentionIcon,
  ThreadIcon,
  WarningIcon,
} from "@/icons";
import { recentTimeLabel } from "@/features/conversations/latest/recent-rows";
import "./activity-inbox.css";
import type { ActivityItemDto, AgentDto } from "@ateam/shared";
import { WorkspaceIcon } from "@/components/workspace-icon";
import { CollectionItemCard } from "@/components/layout/collection-item-card";
import { ChannelIcon } from "@/components/channel-icon";
import {
  AuthorAvatarView,
  AuthorName,
  DeletedActorMarker,
} from "@/features/messages/components/author-avatar-view";
import { presentAuthor } from "@/features/messages/model/author-presentation";
import type { AuthorAvatar } from "@/features/messages/model/author-presentation";
import {
  collectCounterpartAvatarSources,
  presentCounterpart,
} from "@/features/direct-pairs/counterpart-presentation";
import type { CounterpartPresentation } from "@/features/direct-pairs/counterpart-presentation";
import { AVATAR_PX } from "@/components/avatar-scale";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import type { AgentAvatarSource } from "@/features/agents/hooks/avatar-hooks";
import {
  useActivity,
  useClearActivityItem,
  useMarkActivityAllRead,
} from "@/features/attention/hooks";
import { activityItemSource } from "@/features/attention/observe";
import { isChatReminder } from "@/features/attention/reminders";
import { ActivityListSkeleton } from "./activity-list-skeleton";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { PaneHeader, PaneShell } from "../../components/layout/pane-shell";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { useCompactLayout } from "@/navigation/layout";
import { localeTag, t } from "@/lib/i18n";

/** The reminder list preserves the server's order and source links for
 * mentions, followed threads and Agent failures. */
type FilterKey = "all" | "mention" | "thread";

const filterIcons = { all: InboxIcon, mention: MentionIcon, thread: ThreadIcon } as const;
const filterKeys: FilterKey[] = ["all", "mention", "thread"];
const filterLabels = {
  all: "activity.all",
  mention: "activity.mentions",
  thread: "activity.threads",
} as const;

/** Namespaced key into Activity's ONE avatar object-url batch. A face's identity
 *  is `{kind, id}` — users and agents are separate tables, so a bare `id` could
 *  collide and cross-wire two avatars. */
function principalBatchKey(kind: "agent" | "user", id: string): string {
  return `${kind}:${id}`;
}

/** The batch key for an already-resolved face, or `null` when it carries no bytes
 *  at all (a neutral glyph: deleted / unresolved) and is therefore never batched.
 *
 *  Read off the resolved {@link AuthorAvatar} rather than off a DTO's own `kind`
 *  field, because that variant is the ONE vocabulary the two kinds of face in this
 *  list already share: a message sender resolves through `presentAuthor`, a pair
 *  counterpart through `presentCounterpart` — which is also where the endpoint's
 *  `human` → avatar `user` spelling change lives, so it does not happen again
 *  here. */
function avatarBatchKey(avatar: AuthorAvatar): string | null {
  return avatar.variant === "agent" || avatar.variant === "user"
    ? principalBatchKey(avatar.variant, avatar.id)
    : null;
}

function matchesFilter(item: ActivityItemDto, key: FilterKey): boolean {
  switch (key) {
    case "all":
      return true;
    case "mention":
      return item.kind === "mention";
    case "thread":
      // A "Thread" item is anything located in a reply cluster, regardless of
      // kind — overlapping facet, not a partition (a thread @me matches both
      // Mentions and Threads). Single-select, so the user views one lens.
      return item.thread_root_id != null;
  }
}

/** Per-workspace identity for a row's workspace icon + disambiguating name.
 *  `ownerAgentId` feeds the canonical {@link WorkspaceIcon} (null → themed `W`;
 *  set → that agent's avatar). Activity never CLASSIFIES a workspace — it only
 *  resolves an identity — so this shape carries the id alone and no predicate
 *  (#task:2078).
 *
 *  Only the `workspace_channel` arm of a row's location has anything to look up
 *  here (#task:2115): a canonical `direct_pair` is workspace-LESS, so its row draws
 *  no workspace segment rather than an invented one. */
export interface ActivityWorkspaceRef {
  name: string;
  ownerAgentId: string | null;
}

/** Everything row 1 draws and everything `jump()` needs, resolved from the item's
 *  placement in ONE dispatch on `location.kind` (#task:2115) — so the glyph, the
 *  name, the workspace segment and the jump target cannot disagree about which
 *  placement this row is.
 *
 *  The two arms are asymmetric by design, not by omission:
 *    - `workspace_channel` → a workspace coordinate (icon + a name that
 *      disambiguates same-titled channels across workspaces) plus the
 *      conversation's server-side `title`;
 *    - `direct_pair` → NO workspace axis at all. `workspaceId` is `undefined` and
 *      nothing is fabricated to fill the segment: a faked coordinate would build a
 *      channel URL under a workspace the conversation is not in. The name is the
 *      COUNTERPART's, resolved by the pair SSOT (`presentCounterpart`), because a
 *      pair holds no title and the DTO deliberately carries a counterpart instead
 *      of a backend-synthesized display string — UI copy is never computed
 *      server-side (#task:2035). */
interface RowLocation {
  /** Non-null ⟺ the `direct_pair` arm; the row's whole identity. */
  counterpart: CounterpartPresentation | null;
  /** The workspace segment to draw, or null (a DM row, or an id the map has not
   *  resolved yet). */
  workspace: ActivityWorkspaceRef | null;
  /** The jump target's workspace coordinate — `undefined` for a DM, which is what
   *  routes it through the viewer's pair authority. From Activity that resolves to
   *  the workspace-less Activity route `/activity/d/:id` (stays in the shell,
   *  #task:2115); the section, not this field, decides the shell. */
  workspaceId: string | undefined;
  /** Row 1's name, and the subject fallback when the item carries no preview. */
  label: string;
}

function resolveRowLocation(
  location: ActivityItemDto["location"],
  workspaceRefById: ReadonlyMap<string, ActivityWorkspaceRef>,
): RowLocation {
  if (location.kind === "direct_pair") {
    const counterpart = presentCounterpart(location.counterpart);
    return {
      counterpart,
      workspace: null,
      workspaceId: undefined,
      label: counterpart.label,
    };
  }
  return {
    counterpart: null,
    workspace: workspaceRefById.get(location.workspace_id) ?? null,
    workspaceId: location.workspace_id,
    label: location.title,
  };
}

interface ActivityViewProps {
  /** Fixed list width when a conversation is open beside it; fills the section
   *  when nothing is selected. */
  width?: string;
  /** workspace_id → identity (name + icon inputs). A global list spans every
   *  workspace, so each row shows its workspace icon and a name that
   *  disambiguates same-named channels across workspaces. */
  workspaceRefById: ReadonlyMap<string, ActivityWorkspaceRef>;
  /** agent_id → agent, for an agent space's icon (the owning agent's avatar). */
  agentsById: ReadonlyMap<string, AgentDto>;
  /** Jump to a message source — the parent owns section-aware routing. The
   *  section decides the shell (an Activity-list jump STAYS in `/activity/...`;
   *  #task:2115) and the placement decides the coordinate: a workspace channel
   *  carries its own `workspaceId`, a DM has none (its route is workspace-less).
   *  Cross-workspace stable on the channel arm via that carried id. */
  onJump: (target: MessageJumpTarget) => void;
}

export function ActivityView({
  width,
  workspaceRefById,
  agentsById,
  onJump,
}: ActivityViewProps): JSX.Element {
  const readingPosition = useListReadingPosition("activity-list");
  const { data, isLoading, isError } = useActivity();
  const markAllRead = useMarkActivityAllRead();
  const compact = useCompactLayout();
  const [filter, setFilter] = useState<FilterKey>("all");

  const items = useMemo(() => data?.items.filter(isChatReminder) ?? [], [data]);

  // Resolve every FACE this list draws in ONE batch (leaf avatar components never
  // fetch — PR-2), keyed off the FULL list so a filter switch doesn't tear down +
  // refetch. Two producers feed it, and they share one batch and one key namespace
  // rather than growing a second parallel hook — so a principal that is both a
  // counterpart and a sender is fetched once:
  //   - each row's message sender (`preview_sender`);
  //   - each `direct_pair` row's COUNTERPART (#task:2115), which is that row's row-1
  //     identity.
  // display_name is server-guaranteed non-empty, so the fallback glyph path only
  // ever lacks an IMAGE, never a label.
  const avatarSources = useMemo<AgentAvatarSource[]>(() => {
    const byKey = new Map<string, string | null>();
    for (const it of items) {
      const sender = it.preview_sender;
      if (!sender) continue;
      // Keyed by the RESOLVED face, so a sender carrying no bytes (`deleted` /
      // `unresolved` → a neutral glyph) drops out of the batch instead of
      // occupying a slot that can never resolve to an image.
      const key = avatarBatchKey(presentAuthor(sender).avatar);
      if (key) byKey.set(key, sender.avatar_url);
    }
    // Counterparts go through the pair SSOT collector, so the active-only rule and
    // the dedup-by-id live in ONE place; Activity only adds the kind namespace its
    // shared batch needs (the collector has already split by exactly that axis).
    const dm = collectCounterpartAvatarSources(
      items.flatMap((it) => (it.location.kind === "direct_pair" ? [it.location] : [])),
    );
    for (const a of dm.agents) byKey.set(principalBatchKey("agent", a.id), a.avatar_url);
    for (const u of dm.users) byKey.set(principalBatchKey("user", u.id), u.avatar_url);
    return Array.from(byKey, ([id, avatar_url]) => ({ id, avatar_url }));
  }, [items]);
  // The hook keys its result map by the `id` we pass, so the namespaced key is
  // both what goes in and what rows look up by.
  const avatarUrls = useAgentAvatarObjectUrls(avatarSources);

  // Agent-space icons resolve through the SAME canonical `WorkspaceIcon` as the
  // rail / search / archived surfaces — so their uploaded agent avatars must be
  // resolved too, else the owned branch silently degrades to the runtime brand and
  // Activity becomes the only half-canonical surface. Batched over the stable
  // owning-agent set, mirroring `Sidebar`'s `ownerAvatarSources`.
  const ownerAvatarSources = useMemo<AgentAvatarSource[]>(() => {
    const out: AgentAvatarSource[] = [];
    for (const ref of workspaceRefById.values()) {
      // The id itself, not `isAgentSpace`: this loop needs the agent to build an
      // avatar source, so the null check is the identity read (#task:2078). The
      // old `kind !== 'agent_space' ||` conjunct in front of it could not exclude
      // anything the id alone did not already exclude.
      if (!ref.ownerAgentId) continue;
      const agent = agentsById.get(ref.ownerAgentId);
      if (!agent) continue;
      out.push({ id: agent.id, avatar_url: agent.avatar_url });
    }
    return out;
  }, [workspaceRefById, agentsById]);
  const ownerAgentAvatarUrls = useAgentAvatarObjectUrls(ownerAvatarSources);

  // Per-chip counts off the full (unfiltered) list, so each chip answers "how
  // many of this kind wait on me".
  const counts = useMemo(() => {
    const c: Record<FilterKey, number> = { all: 0, mention: 0, thread: 0 };
    for (const it of items) {
      c.all += 1;
      if (it.kind === "mention") c.mention += 1;
      if (it.thread_root_id != null) c.thread += 1;
    }
    return c;
  }, [items]);

  const filtered = useMemo(() => items.filter((it) => matchesFilter(it, filter)), [items, filter]);
  const directed = filtered.filter((it) => it.salience === "directed");
  const ambient = filtered.filter((it) => it.salience === "ambient");

  const markAll = () => markAllRead.mutate(items);
  const canMarkAll = items.length > 0 && !markAllRead.isPending;

  return (
    <PaneShell width={width} className="activity-inbox">
      <PaneHeader
        icon={<BellIcon className="size-4" aria-hidden />}
        title={t("ui.chatReminders")}
        trailing={
          items.length > 0 ? (
            <button
              type="button"
              title={t("activity.markAllRead")}
              aria-label={t("activity.markAllRead")}
              onClick={markAll}
              disabled={!canMarkAll}
              className={
                compact
                  ? "ml-auto glass-surface glass-round focus-outline"
                  : "ml-auto grid size-7 place-items-center rounded-(--control-radius) text-text-muted transition-colors hover:bg-(--bg-option-hover) hover:text-text-primary focus-outline"
              }
            >
              <CheckAllIcon size={compact ? 20 : 16} />
              <span className="activity-clear-label">{t("activity.markAllRead")}</span>
            </button>
          ) : undefined
        }
        nativeActions={[
          canMarkAll
            ? {
                id: "mark-all-read",
                label: t("activity.markAllRead"),
                icon: iconMarkup(CheckAllIcon),
                run: markAll,
              }
            : null,
        ]}
      />

      <div className="activity-layout">
        {items.length > 0 && (
          <div className="activity-filters" role="group" aria-label={t("ui.chatReminders")}>
            {filterKeys.map((key) => {
              const Icon = filterIcons[key];
              return (
                <button
                  key={key}
                  type="button"
                  data-filter-chip
                  aria-pressed={key === filter}
                  onClick={() => setFilter(key)}
                >
                  <Icon aria-hidden />
                  <span>{t(filterLabels[key])}</span>
                  {counts[key] > 0 ? (
                    <span className="activity-filter-count">{counts[key]}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
        <div {...readingPosition} data-scroll-root className="activity-scroll">
          {isLoading ? (
            <ActivityListSkeleton />
          ) : isError || filtered.length === 0 ? (
            <ActivityEmptyState failed={isError} filter={items.length === 0 ? "all" : filter} />
          ) : (
            <div className="activity-feed">
              {directed.length > 0 ? (
                <ActivitySection
                  label={t("activity.requiresAttention")}
                  items={directed}
                  workspaceRefById={workspaceRefById}
                  agentsById={agentsById}
                  ownerAgentAvatarUrls={ownerAgentAvatarUrls}
                  avatarUrls={avatarUrls}
                  onJump={onJump}
                />
              ) : null}
              {ambient.length > 0 ? (
                <ActivitySection
                  label={t("activity.subscribed")}
                  items={ambient}
                  workspaceRefById={workspaceRefById}
                  agentsById={agentsById}
                  ownerAgentAvatarUrls={ownerAgentAvatarUrls}
                  avatarUrls={avatarUrls}
                  onJump={onJump}
                />
              ) : null}
            </div>
          )}
        </div>
      </div>
    </PaneShell>
  );
}

function ActivityEmptyState({
  failed,
  filter,
}: {
  failed: boolean;
  filter: FilterKey;
}): JSX.Element {
  const Icon = failed ? WarningIcon : filter === "all" ? CheckAllIcon : filterIcons[filter];
  return (
    <div className="activity-empty" data-state={failed ? "error" : filter}>
      <Icon className="size-5 text-text-muted" aria-hidden />
      <h2>
        {failed
          ? t("activity.couldntLoadActivity")
          : filter === "all"
            ? t("activity.allCaughtUp")
            : t(`activity.emptyFilter.${filter}`)}
      </h2>
      {failed ? <p>{t("activity.checkYourConnectionAnd")}</p> : null}
    </div>
  );
}

function ActivitySection({
  label,
  items,
  workspaceRefById,
  agentsById,
  ownerAgentAvatarUrls,
  avatarUrls,
  onJump,
}: {
  label: string;
  items: ActivityItemDto[];
  workspaceRefById: ReadonlyMap<string, ActivityWorkspaceRef>;
  agentsById: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls: ReadonlyMap<string, string | null>;
  avatarUrls: ReadonlyMap<string, string | null>;
  onJump: (target: MessageJumpTarget) => void;
}): JSX.Element {
  return (
    <section className="activity-section">
      <h2 className="activity-section-heading">{label}</h2>
      <ul className="activity-items">
        {items.map((item) => (
          <ActivityRow
            key={item.id}
            item={item}
            workspaceRefById={workspaceRefById}
            agentsById={agentsById}
            ownerAgentAvatarUrls={ownerAgentAvatarUrls}
            avatarUrls={avatarUrls}
            onJump={onJump}
          />
        ))}
      </ul>
    </section>
  );
}

function ActivityRow({
  item,
  workspaceRefById,
  agentsById,
  ownerAgentAvatarUrls,
  avatarUrls,
  onJump,
}: {
  item: ActivityItemDto;
  /** The whole map, not a pre-resolved ref: WHETHER this row has a workspace
   *  segment is part of the placement dispatch, and that dispatch happens exactly
   *  once, here (`resolveRowLocation`). */
  workspaceRefById: ReadonlyMap<string, ActivityWorkspaceRef>;
  agentsById: ReadonlyMap<string, AgentDto>;
  ownerAgentAvatarUrls: ReadonlyMap<string, string | null>;
  /** The list's ONE face batch, keyed by {@link principalBatchKey} — senders and
   *  DM counterparts alike. */
  avatarUrls: ReadonlyMap<string, string | null>;
  onJump: (target: MessageJumpTarget) => void;
}): JSX.Element {
  const clearItem = useClearActivityItem();

  // The row's ONE placement dispatch: row 1's glyph, name and workspace segment
  // plus the jump target all read from it (#task:2115).
  const location = resolveRowLocation(item.location, workspaceRefById);
  const isDirectPair = location.counterpart !== null;
  const counterpartKey = location.counterpart ? avatarBatchKey(location.counterpart.avatar) : null;
  const counterpartObjectUrl = counterpartKey ? (avatarUrls.get(counterpartKey) ?? null) : null;

  // Navigation needs a message anchor; agent_failed has none (pure read_at).
  const canJump = item.message_id != null;
  const jump = () => {
    if (item.message_id == null) return;
    onJump({
      // Undefined on the DM arm (see `RowLocation`): a workspace-less target is
      // what routes the jump through the viewer's pair authority, and a
      // fabricated coordinate would instead build a channel URL under a
      // workspace this conversation is not in. `handleJumpToMessage` keeps the
      // jump in-section, so from here it lands on `/activity/d/:id` (#task:2115).
      workspaceId: location.workspaceId,
      channelId: item.conversation_id,
      threadRootId: item.thread_root_id,
      messageId: item.message_id,
    });
  };

  // The root is secondary context for the triggering reply. Both previews come
  // from the Activity projection, including when the source is not open.
  const hasRootLine = item.thread_root_id != null && !!item.thread_root_preview;
  // In a direct conversation the counterpart is its identity, even when the
  // anchor's sender snapshot differs. Draw that face only once.
  const author = !isDirectPair && item.preview_sender ? presentAuthor(item.preview_sender) : null;
  const senderKey = author ? avatarBatchKey(author.avatar) : null;
  const senderObjectUrl = senderKey ? (avatarUrls.get(senderKey) ?? null) : null;
  const clearSource = activityItemSource(item);
  const preview = item.preview ? plainTextFromMarkdown(item.preview).trim() : null;
  const timestamp = new Date(item.timestamp);
  const handleRowClick = () => {
    if (!canJump) return;
    // Only a notification-backed item is cleared on open: opening the source
    // doesn't auto-read its notification, so clear it explicitly. A stream-backed
    // item (any `unread`, INCLUDING DM positional) is cleared by navigation's
    // open-time mark-read, so clearing again here would be a redundant second
    // path. Deriving this from `clearSource.kind` (not the item's kind/salience)
    // keeps the decision in lockstep with the routing chokepoint.
    if (clearSource?.kind === "notification") {
      clearItem.mutate(clearSource);
    }
    jump();
  };

  const sourceContent = (
    <>
      <span className="activity-face" aria-hidden>
        {item.kind === "agent_failed" ? (
          <WarningIcon className="text-error" />
        ) : location.counterpart ? (
          <AuthorAvatarView
            avatar={location.counterpart.avatar}
            size={AVATAR_PX.lg}
            label={location.label}
            objectUrlOverride={counterpartObjectUrl}
          />
        ) : author ? (
          <AuthorAvatarView
            avatar={author.avatar}
            size={AVATAR_PX.lg}
            label={author.label}
            objectUrlOverride={senderObjectUrl}
          />
        ) : (
          <ChannelIcon variant="sticker" density="lg" />
        )}
      </span>
      <span className="activity-copy">
        <span className="activity-byline">
          {author ? (
            <AuthorName presentation={author} className="activity-name" />
          ) : (
            <span className="activity-name">{location.label}</span>
          )}
          {location.counterpart?.isDeleted ? <DeletedActorMarker /> : null}
          {item.kind === "mention" ? (
            <span className="activity-mention" role="img" aria-label={t("activity.mentions")}>
              <MentionIcon aria-hidden />
            </span>
          ) : null}
          {!!item.unread_count && item.unread_count > 0 ? (
            <span className="activity-unread">
              {t("activity.newCount", { n: item.unread_count > 99 ? "99+" : item.unread_count })}
            </span>
          ) : null}
        </span>
        {item.kind === "agent_failed" ? (
          <span className={preview ? "sr-only" : "activity-preview"}>
            {t("activity.agentStartFailed")}
          </span>
        ) : null}
        {preview ? <span className="activity-preview">{preview}</span> : null}
        {hasRootLine ? (
          <span className="activity-context">
            <ThreadIcon aria-hidden />
            <span>{plainTextFromMarkdown(item.thread_root_preview ?? "")}</span>
          </span>
        ) : null}
        {!isDirectPair && (location.workspace || author) ? (
          <span className="activity-location">
            {location.workspace ? (
              <>
                <WorkspaceIcon
                  ownerAgentId={location.workspace.ownerAgentId}
                  agentsById={agentsById}
                  ownerAgentAvatarUrls={ownerAgentAvatarUrls}
                  size={14}
                />
                <span>{location.workspace.name}</span>
              </>
            ) : null}
            {location.workspace && author ? <i aria-hidden>/</i> : null}
            {author ? (
              <>
                <ChannelIcon variant="sticker" density="sm" />
                <span>{location.label}</span>
              </>
            ) : null}
          </span>
        ) : null}
      </span>
      <time
        className="activity-time"
        dateTime={timestamp.toISOString()}
        title={timestamp.toLocaleString(localeTag)}
      >
        {recentTimeLabel(item.timestamp, Date.now())}
      </time>
    </>
  );

  return (
    <li>
      <CollectionItemCard className="activity-item">
        {canJump ? (
          <button type="button" className="activity-source" onClick={handleRowClick}>
            {sourceContent}
          </button>
        ) : (
          <div className="activity-source">{sourceContent}</div>
        )}
        {clearSource ? (
          <button
            type="button"
            className="activity-clear"
            title={t("activity.markAsRead")}
            aria-label={t("activity.markAsRead")}
            onClick={() => clearItem.mutate(clearSource)}
          >
            <CheckIcon aria-hidden />
          </button>
        ) : null}
      </CollectionItemCard>
    </li>
  );
}
