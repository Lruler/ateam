import { useQuery as useAttentionQuery } from "@tanstack/react-query";
import { projectAttention, type WorkSource } from "@/features/workspaces/project-attention";
import { ProjectWorkTree } from "@/features/workspaces/project-work-tree";
import "./conversation-studio.css";
import "./group-work.css";
import { isCommittedMessage } from "@/features/channels/pending-message";
import { usePageLive } from "@/navigation/page-stack";
import { DelegationDialog } from "@/features/tasks/message-delegation/delegation-dialog";
import {
  LeadCollaborationContext,
  MessageDelegationContext,
} from "@/features/tasks/message-delegation/action-context";
import { createPortal } from "react-dom";
import { useCollaborationWorkspace } from "../conversation-workspace-context";
import { useCompactLayout } from "@/navigation/layout";
import { useEventCallback } from "@/hooks/use-event-callback";
import { MobileNavigationSlot } from "@/components/layout/mobile-header-slot";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  CloseIcon,
  CollapseIcon,
  DirectMessageIcon,
  ExpandIcon,
  MembersIcon,
  MoreIcon,
  SearchIcon,
  ThreadIcon,
} from "@/icons";
import { Composer, type ComposerReplyHandle } from "@/features/messages/components/composer";
import { quoteFromMessage } from "@/features/messages/components/message-quote";
import { useServerFeature } from "@/features/session/server-environment";
import { SelectionQuoteToolbar } from "@/features/messages/components/selection-quote-toolbar";
import { ChannelJoinBar } from "@/features/messages/components/channel-join-bar";
import { QuotedMessagePreview } from "@/features/messages/components/quoted-message-preview";
import { openAttachmentExternally } from "@/features/messages/model/open-attachment";
import {
  attachmentPreviewKind,
  resolveAttachmentOpenRoute,
} from "@/features/attachments/attachment-preview";
import { ConversationViewSkeleton } from "@/features/conversation-shell/components/conversation-view-skeleton";
import { TaskRefContextProvider } from "@/features/tasks/components/task-ref-context";
import { routes, useNav, useRouteState } from "@/router";
import { CollaborationHint } from "@/features/tasks/message-delegation/lead-message-entry";
import { readLeadAgentId } from "@/features/tasks/message-delegation/lead-proposal";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import {
  useAgentRunStates,
  useChannelAgents,
  useConversationUnread,
} from "@/features/channels/hooks";
import { selectActiveRunStates } from "@/features/messages/model/composer-activity";
import { RunSpinner } from "@/components/run-spinner";
import { useChannelMessageWindow } from "../use-channel-message-window";
import { useChannelMembership } from "@/features/channels/use-channel-membership";
import { useJoinChannel, useWorkspaces } from "@/features/workspaces/hooks";
import { agentHomeConversationTitle } from "@/features/workspaces/workspace-name";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import type { WorkspaceChannelReference } from "@/features/messages/components/conversation-ref";
import { MemberStrip } from "./channel-view/member-strip";
import { MessageList } from "./channel-view/message-list";
import { InlineFindBar } from "./inline-find-bar";
import { useInlineFindController, useInlineFindHotkey } from "@/features/search/use-inline-find";
import {
  directPairSenderSeed,
  type AdvancedSearchSeed,
} from "@/features/search/advanced-search-seed";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import type { AttachmentSnapshot, MessageDto } from "@ateam/shared";
import type { ConversationPaneDescriptor } from "@/features/conversations/pane-descriptor";
import {
  composerDirectory,
  paneCapabilities,
  projectConversationPaneMode,
  rosterQueryTarget,
} from "@/features/conversations/pane-mode";
import { ConversationPaneCapabilitiesProvider } from "@/features/conversations/pane-capabilities-context";
import { focusAgentSideSection } from "@/features/agents/components/agent-view";
import {
  ConversationHeaderIdentity,
  useHeaderIdentityIcon,
} from "./channel-view/conversation-header-identity";
import { paneChrome } from "../../../components/layout/pane-chrome";
import { FloatingPaneChrome } from "@/components/layout/pane-shell";
import { cn } from "@/lib/cn";
import { ConversationTabBar, tabPresentation } from "./channel-view/conversation-tab-bar";
import {
  iconMarkup,
  useNativeBar,
  useNativeBarPlatform,
  type PageBarDeclaration,
} from "@/components/layout/native-page-bar";
import { ChannelAttachmentTab } from "./channel-view/channel-attachment-tab";
import { useConversationTabs } from "@/features/conversations/use-conversation-tabs";
import { isRemovable, tabKey } from "@/features/conversation-shell/model/conversation-tabs";
import {
  taskBoardContainerForPane,
  type TaskBoardContainer,
} from "@/features/tasks/model/task-container";
import { t, useLocale } from "@/lib/i18n";

interface ChannelViewProps {
  /** Whether this conversation's container has a `#` channel namespace: true for
   *  any resolved workspace, false BOTH for a workspace-less conversation (a
   *  `direct_pair`, #task:2035) and for a workspace whose row hasn't resolved.
   *  Both must withhold every channel-like affordance, so one `false` serves.
   *  This used to be the parent workspace's KIND, but no consumer under here ever
   *  told the two kinds apart — the divergences are all "is there a channel
   *  namespace at all" (#task:2078). */
  hasChannelNamespace: boolean;
  /** Display name of this conversation's workspace, resolved ONCE by the pane
   *  owner from its id→name authority and threaded down as a sibling to
   *  `hasChannelNamespace` — never looked up in this leaf (#task:2126). The
   *  Composer's `#` picker spells a semantic channel locator with it. Null in a
   *  WIDER set than `workspace_id` is null: a workspace-less conversation, an
   *  unresolved row, AND a resolved Agent Space (whose name the locator grammar
   *  cannot spell — see `locatorWorkspaceName`). Every null falls the picker back
   *  to `#conv:<id>`. */
  workspaceName: string | null;
  conversation: ConversationPaneDescriptor | null;
  /** True when a channel IS selected in the route but its workspace's channel
   *  list hasn't resolved yet (e.g. a cross-workspace jump from Activity's
   *  "back to source"): `conversation` is transiently null. Distinguishes this
   *  loading window from "no channel selected" so the pane shows a loader
   *  instead of the misleading "select a channel" empty state (#task:1269). */
  resolving?: boolean;
  /** True when the read that would resolve `conversation` FAILED and left
   *  nothing — a third state beside "still resolving" and "nothing selected"
   *  (#task:2035). Both of the others lie about a failure: the skeleton promises
   *  an answer that is not coming, and "Select a channel" claims the viewer
   *  chose nothing. Only consulted when `conversation` is null and `resolving`
   *  is false, so an in-flight retry keeps showing the loader. */
  loadFailed?: boolean;
  /** True when the authority ANSWERED and the route's conversation is not one
   *  the viewer can open — today the `direct_pair` arm's settled absence: a bad
   *  or stale `/chat/d/:id`, or a pair the viewer is no longer an endpoint of
   *  (#task:2035). A FOURTH state, because "Select a channel" would claim the
   *  viewer chose nothing while the route names a conversation, and the loader
   *  would promise an answer that has already arrived. Only consulted when
   *  `conversation` is null and neither `resolving` nor `loadFailed` holds. */
  notFound?: boolean;
  parentTitle?: string | null;
  /** One-shot scroll-to target. When set and the target message is in
   *  the current channel, MessageList scrolls + flashes it, then calls
   *  `onJumped` so the parent can clear the target (otherwise switching
   *  workspaces and back would re-trigger the scroll). */
  jumpTarget?: { channelId: string; messageId: string } | null;
  /** When true, App is still fetching an `around_message_id` window
   *  for the current `jumpTarget` and the message may not yet be in
   *  cache. MessageList's jump effect uses this to distinguish
   *  "still priming, wait" from "primed and not present, give up"
   *  on `idx === -1`. Bound by App to the latest jump attempt's
   *  `(channelId, messageId)`; superseded by any newer jump. */
  jumpPrimePending?: boolean;
  onJumped?: () => void;
  /** Called when the user clicks Thread / the reply badge on a main-line
   *  message — opens that message's thread (reply cluster) in the right
   *  pane. Receives the root message id. When undefined the Thread action
   *  is hidden (secondary panes can't open nested threads). */
  onOpenThread?: (rootMessageId: string, jumpToMessageId?: string) => void;
  /** When set, renders an X button in the header that calls this back.
   *  Used by the right-side secondary pane to close itself. */
  onCloseChild?: () => void;
  /** Localized aria/title text for the close button. Defaults to
   *  `'关闭 Thread'` for back-compat. PR-1 secondary pane is generic
   *  (channel/thread/dm), so the caller decides — `'关闭 Thread'` for
   *  thread panes, `'关闭侧栏'` for `?side=<channel>` panes. Ignored
   *  when `onCloseChild` is undefined. */
  closeLabel?: string;
  /** "View in channel" handler — for thread panes, jumps the parent
   *  pane to the original anchor message. Receives the original
   *  message id (which lives in the thread_anchor system message). */
  onJumpToOriginal?: (messageId: string) => void;
  /** Reports this channel's thread anchor target back up so the caller
   *  can persistently highlight that message in the parent pane while
   *  this view is open. Fires with the id when known, null otherwise. */
  onThreadAnchorResolved?: (originalMessageId: string | null) => void;
  /** Persistently mark a message in this view's list with the hover
   *  frame — used by the parent pane to surface "the message a thread
   *  is anchored to". */
  highlightedMessageId?: string | null;
  /** Toggle thread fullscreen (parent pane hidden). Only meaningful
   *  alongside `onCloseChild` (i.e. when this view is the thread pane). */
  onToggleFullscreen?: () => void;
  /** Whether the thread pane is currently fullscreen. Drives the icon
   *  toggle (Maximize2 ↔ Minimize2). */
  isFullscreen?: boolean;
  /** Current-workspace top-level conversation id map for inline `#conv:<id>` refs. */
  conversationRefsById?: Map<string, WorkspaceChannelReference>;
  onOpenConversationRef?: (id: string) => void;
  /** Click handler for inline `#<channel_name>` chips. The chip's
   *  resolution scope is this conversation's workspace, so the caller
   *  binds the workspace id and we hand it the resolved channel id. */
  onOpenChannelRef?: (workspaceId: string, channelId: string) => void;
  /** Opens a task's detail in the side pane. Receives the RESOLVED task id.
   *  An inline `#task:<n>` chip resolves `#<n>` against this conversation's
   *  workspace before opening the detail. */
  onOpenTask?: (taskId: string) => void;
  /** In-conversation header find (#task:1335). When provided, the header shows
   *  a search-toggle icon that opens the inline find bar below it. The callback
   *  navigates to a prev/next match in THIS channel via App's shared jump/prime
   *  path (`handleJumpToMessage`) — so off-window matches are materialised, not
   *  skipped. Absent → no find affordance (e.g. secondary panes, which don't
   *  support being jumped into). */
  onJumpToMessage?: (params: MessageJumpTarget) => void;
  /** Opens the advanced `SearchPanel` with this pane's own coordinate translated
   *  into the axes that panel HAS (shiki #task:1335, #task:2114): a channel
   *  seeds its workspace, a `direct_pair` seeds its counterpart as the sender.
   *  See `AdvancedSearchSeed` for why a pair cannot seed a container. */
  onOpenAdvancedSearch?: (seed: AdvancedSearchSeed) => void;
  /** Enables document preview tabs in the primary pane. */
  viewTabsEnabled?: boolean;
  /** Preview a document opened from the thread pane in the primary conversation. */
  openAttachmentRequest?: {
    conversationId: string;
    attachment: AttachmentSnapshot;
  } | null;
  onAttachmentRequestConsumed?: () => void;
}

export const ChannelView = memo(function ChannelView(props: ChannelViewProps): JSX.Element {
  useLocale();
  if (!props.conversation) {
    if (props.resolving) {
      // A channel IS selected but its descriptor is still resolving (a
      // cross-workspace jump waiting on the channels list). Show the full
      // conversation skeleton — same header/messages/composer shape the live
      // view will take — so the swap never jumps and we never flash the
      // "no channel" empty text during the 1-2s resolve.
      return <ConversationViewSkeleton />;
    }
    if (props.loadFailed) {
      // Resolved to a FAILURE, not to an absence: say so plainly. Re-entering
      // the conversation remounts the query, which refetches an errored key, so
      // "reopen" is a real retry rather than advice we can't honour.
      return (
        <main
          data-panel="chat"
          className="flex h-full min-w-0 flex-1 items-center justify-center text-sm text-text-muted"
          style={paneChrome}
        >
          {t("conversationShell.couldntLoadThisConversation")}
        </main>
      );
    }
    if (props.notFound) {
      // Resolved to an ANSWERED absence: the route names a conversation and the
      // authority says this viewer cannot open it. Neither the loader nor
      // "Select a channel" is true here.
      return (
        <main
          data-panel="chat"
          className="flex h-full min-w-0 flex-1 items-center justify-center text-sm text-text-muted"
          style={paneChrome}
        >
          {t("conversationShell.thisConversationIsntAvailable")}
        </main>
      );
    }
    return (
      <main
        data-panel="chat"
        className="flex h-full min-w-0 flex-1 items-center justify-center text-sm text-text-muted"
        style={paneChrome}
      >
        {t("conversationShell.selectAChannel")}
      </main>
    );
  }
  return <ActiveChannelView {...props} conversation={props.conversation} />;
});

// Split out so the React-Query hooks below only mount once a channel
// exists — keeps hook order stable across the null transition.
function ActiveChannelView({
  hasChannelNamespace,
  workspaceName,
  conversation,
  parentTitle,
  jumpTarget,
  jumpPrimePending = false,
  onJumped,
  onOpenThread,
  onCloseChild,
  closeLabel = t("conversationShell.closeThread"),
  onJumpToOriginal,
  onThreadAnchorResolved,
  highlightedMessageId,
  onToggleFullscreen,
  isFullscreen,
  conversationRefsById,
  onOpenConversationRef,
  onOpenChannelRef,
  onOpenTask,
  onJumpToMessage,
  onOpenAdvancedSearch,
  viewTabsEnabled = false,
  openAttachmentRequest,
  onAttachmentRequestConsumed,
}: ChannelViewProps & { conversation: ConversationPaneDescriptor }): JSX.Element {
  // Per-viewer membership gate. A PUBLIC channel is readable by a
  // workspace user who has not joined it: they browse (message history + thread
  // content + inline attachment preview) with a Join affordance in place of the
  // composer, and every member effect / mutation is withheld. The three-state
  // (member | nonmember | unknown) is resolved by the shared hook from the
  // carrier's own authoritative `is_member` (or a channel-detail fetch when a
  // deep-link carrier lacks it). The gate is FAIL-CLOSED: until it resolves to
  // `member`, no member effect fires and no write affordance renders. DMs and
  // private channels always resolve to `member` (the backend stamps
  // `is_member: true`), so this is a no-op regression-wise there.
  //
  // A `direct_pair` takes the third argument instead (#task:2035): it has no
  // membership axis, no `is_member` carrier and no channel detail to fetch — see
  // `directPairGate`.
  // The pane's MODE, projected ONCE from the conversation's placement
  // (#task:2039). Every placement-dependent affordance below reads
  // `paneCaps` instead of re-deriving the mode from `workspace_id === null`, the
  // route, or a local boolean — that scatter is what produced four separate
  // dogfood findings. It decides UI capability only; authorization stays the
  // backend's answer (@Cindy).
  const paneMode = projectConversationPaneMode(conversation);
  const paneCaps = paneCapabilities(paneMode);
  const isDirectPair = paneMode.kind === "direct_message";
  const searchLabel = t(
    isDirectPair
      ? "conversationShell.searchThisConversation"
      : "conversationShell.searchThisChannel",
  );
  const { gate, detailVisibility } = useChannelMembership(
    conversation,
    conversation.id,
    isDirectPair ? { readOnly: conversation.read_only === true } : null,
  );
  const joinChannel = useJoinChannel(conversation.workspace_id);
  // WHETHER this pane reads the roster at all, resolved once from the capability
  // and the membership gate (`rosterQueryTarget`). Non-null is also the single
  // gate for every roster SURFACE below, so the reads and the affordances cannot
  // drift apart: a pane that shows no member surfaces starts no roster query, and
  // one that starts none shows nothing that would be empty (@Cindy, #task:2039
  // review — capability, not "the response happened to be empty").
  const rosterTarget = rosterQueryTarget(paneCaps, conversation.id, gate.allowMemberEffects);

  const tabController = useConversationTabs(conversation.id);
  const taskBoardContainer = useMemo<TaskBoardContainer | null>(
    () => taskBoardContainerForPane(paneMode, { conversationId: conversation.id }),
    [paneMode, conversation.id],
  );
  const canPreviewAttachments =
    viewTabsEnabled && gate.allowMemberEffects && taskBoardContainer !== null;
  const showDocumentStrip = canPreviewAttachments && tabController.tabs.length > 1;
  const activeTab = canPreviewAttachments
    ? tabController.tabs.find((tab) => tabKey(tab) === tabController.activeKey)
    : undefined;
  const activeAttachmentTab = activeTab?.kind === "attachment" ? activeTab : undefined;
  // Keep Chat mounted behind document previews so it keeps its scroll position.
  const chatSurfaceActive = !activeAttachmentTab;
  const handleOpenAttachment = useCallback(
    (attachment: AttachmentSnapshot) => {
      tabController.openTab({
        kind: "attachment",
        attachmentId: attachment.id,
        filename: attachment.filename,
        contentType: attachment.content_type,
      });
    },
    [tabController.openTab],
  );

  // Resolve a thread attachment against the mounted conversation, since the
  // viewer may have switched conversations before the request arrives.
  useEffect(() => {
    if (!openAttachmentRequest) return;
    const { attachment } = openAttachmentRequest;
    const route = resolveAttachmentOpenRoute({
      requestConversationId: openAttachmentRequest.conversationId,
      currentConversationId: conversation.id,
      previewKind: attachmentPreviewKind(attachment.content_type, attachment.filename),
      tabStripShown: canPreviewAttachments,
    });
    if (route === "preview") {
      handleOpenAttachment(attachment);
    } else if (route === "os-open") {
      void openAttachmentExternally(attachment);
    }
    onAttachmentRequestConsumed?.();
  }, [
    openAttachmentRequest,
    conversation.id,
    canPreviewAttachments,
    handleOpenAttachment,
    onAttachmentRequestConsumed,
  ]);

  // Per-viewer server-scored unread for this conversation's reply-clusters
  // (#task:1226). The SINGLE source of the chip's "N new" + first-unread —
  // sparse (only roots with unread > 0). Settled from REST after
  // `unread_updated` or this client's successful observe(); the message-window
  // summary no longer carries unread. Gated OFF for a non-member (reading
  // per-viewer unread state is a member effect) — the hook disables its query +
  // WS interest when passed a null id.
  const conversationUnread = useConversationUnread(
    gate.allowMemberEffects ? conversation.id : null,
  ).data;
  const threadUnreadByRoot = conversationUnread?.threads;
  const agentDirectory = useAgents();
  const { data: agents = [] } = agentDirectory;
  const agentAvatarUrls = useAgentAvatarObjectUrls(agents);

  const closed = conversation.closed_at !== null;
  const isArchived = conversation.archived_at !== null;
  const replyRef = useRef<ComposerReplyHandle>(null);
  const quotesEnabled = useServerFeature("message_quotes_enabled");
  const onReply = useCallback((message: MessageDto) => {
    replyRef.current?.replyTo(quoteFromMessage(message));
  }, []);
  const openQuote = useCallback(
    (messageId: string) => {
      onJumpToMessage?.({
        workspaceId: conversation.workspace_id ?? undefined,
        channelId: conversation.id,
        messageId,
        preserveSidePanel: true,
      });
    },
    [conversation.id, conversation.workspace_id, onJumpToMessage],
  );
  const canOpenSettings = hasChannelNamespace && gate.allowMutations;
  const nav = useNav();
  const route = useRouteState();
  const settingsActive = route.channelSettingsId === conversation.id;
  const toggleHeaderSettings = () => {
    if (settingsActive) nav.closeChannelSettings();
    else nav.openChannelSettings(conversation.id);
  };
  // The member directory is available for member-visible channels.
  // `rosterTarget` is null for a non-member and for a placement with no roster
  // (a `direct_pair`), and a null id disables the query AND the WS interest — so
  // a DM starts neither read.
  const channelRoster = useChannelAgents(rosterTarget);
  const { data: channelAgents = [] } = channelRoster;
  const compact = useCompactLayout();
  const groupId =
    taskBoardContainer?.kind === "workspace_channel" && hasChannelNamespace && !onCloseChild
      ? taskBoardContainer.workspaceId
      : null;
  const [dispatchSource, setDispatchSource] = useState<MessageDto | null>(null);
  const [tree, setTree] = useState<WorkSource | null>(null);
  const [leadSource, setLeadSource] = useState<MessageDto | null>(null);
  const collaborationWorkspace = useCollaborationWorkspace();
  const live = usePageLive();
  const canManageDispatch =
    !!groupId &&
    canPreviewAttachments &&
    !!onOpenTask &&
    chatSurfaceActive &&
    gate.allowMutations &&
    !closed &&
    !isArchived &&
    !conversation.read_only;
  const canDispatch = canManageDispatch && live;
  const canViewCollaboration = !!groupId && !!onOpenTask && !!collaborationWorkspace;
  const revealRoute = collaborationWorkspace?.revealRoute;
  const openThreadFromChat = useCallback(
    (root: string, reply?: string) => {
      revealRoute?.("thread", root);
      onOpenThread?.(root, reply);
    },
    [onOpenThread, revealRoute],
  );
  const openTaskFromChat = useCallback(
    (task: string) => {
      revealRoute?.("task", task);
      onOpenTask?.(task);
    },
    [onOpenTask, revealRoute],
  );
  useEffect(() => {
    setDispatchSource(null);
    setLeadSource(null);
    setTree(null);
  }, [conversation.id]);
  // Thread children carry a single thread_anchor system message — the
  // header surfaces it as "Thread — #parent" + jump-back. The row
  // itself is filtered out of the message list below.
  const messageWindow = useChannelMessageWindow({
    conversationId: conversation.id,
    jumpTarget,
    jumpPrimePending,
    onJumped,
    onThreadAnchorResolved,
    markReadEnabled: gate.allowMemberEffects,
  });
  const { anchor, anchorMessageId, visibleMessages, effectiveJumpMessageId } = messageWindow;
  const showThreadHeader = !!onCloseChild && !!anchor;
  // Same run-state reader as the composer activity line, so the title bar and
  // the composer never disagree about whether an agent is working. A thread
  // header shows the anchor's title, and the stream is channel-scoped, so the
  // glyph is withheld there rather than attributing main-line work to a thread.
  const { data: runStates = [] } = useAgentRunStates(conversation.id);
  const headerRunning = !showThreadHeader && selectActiveRunStates(runStates).length > 0;

  // A message jump's destination is the chat stream, so any jump landing in THIS
  // conversation brings Chat to the front. Without it the scroll/highlight
  // happens under whatever tab is in front (an opaque overlay) and the viewer
  // sees nothing — true for the Attachments tab's own locate action and for an
  // external jump (Saved, Activity, a task) that happens to target the open
  // conversation. One destination rule, not a second reveal state.
  useEffect(() => {
    if (effectiveJumpMessageId === null) return;
    tabController.setActive("chat");
  }, [effectiveJumpMessageId, tabController.setActive]);

  // The reply affordance (open thread + per-root reply badge) is
  // actionable only on the parent pane, gated by `onOpenThread` being
  // passed. The secondary `?side` pane passes it undefined
  // so the action is hidden. Per-root reply counts come from the message
  // window's cut3-6 sidecar (`replyCountsByRoot`) — there is no separate
  // threads query anymore.

  // Bind a TaskRefContext to this pane's conversation. Inline `#task:<n>`
  // chips inside this pane resolve their numeric reference against
  // `conversation.id` — the message's conversation, not the primary-selected
  // one. The server derives that conversation's board (workspace OR DirectPair)
  // and point-reads by number, so cross-workspace `?side` panes and DM panes
  // both resolve transparently; the click hands up the resolved id, which
  // needs no scope. `workspace_id` (null for a DM) is the CACHE-scope coord —
  // it collapses this channel and its siblings onto one by-number cell.
  const taskRefContext = useMemo(
    () => ({
      conversationId: conversation.id,
      workspaceId: conversation.workspace_id,
      onOpenTask: onOpenTask ? openTaskFromChat : undefined,
    }),
    [conversation.id, conversation.workspace_id, onOpenTask, openTaskFromChat],
  );
  const handleOpenChannelRef = useCallback(
    (channelId: string) => {
      // `#channel` refs resolve per-workspace, so a workspace-less pane has no
      // namespace to open one in and the affordance is withheld below rather
      // than guessing a workspace here.
      const workspaceId = paneCaps.workspaceScope;
      if (workspaceId === null) return;
      onOpenChannelRef?.(workspaceId, channelId);
    },
    [paneCaps.workspaceScope, onOpenChannelRef],
  );

  // In-conversation header find (#task:1335). Local to this pane. Navigation is
  // an "ensure the match is visible" op, NOT "reopen a message window" (Cindy):
  //   • match already in the LOADED window (data, not DOM — a virtualized row
  //     can be loaded-but-unmounted) → MessageList scrolls to it locally via
  //     `searchActiveMessageId` (no prime, no list remount → no white flash).
  //   • match off the loaded window → App's jump/prime path materialises it.
  // Offered only when the pane supports being jumped into (`onJumpToMessage`
  // present) — secondary `?side` panes don't, so they show no find affordance.
  const findEnabled = !!onJumpToMessage;
  // In-channel find is a member surface — the allowlist restores it
  // only on join. Gate the toggle, the ⌘F hotkey, and the overlay together.
  const findAvailable = findEnabled && gate.allowMemberEffects;
  const loadedMessageIds = useMemo(
    () => new Set(visibleMessages.map((m) => m.id)),
    [visibleMessages],
  );
  const inlineFindNavigate = useCallback(
    (messageId: string) => {
      // Ensure-visible: an in-window match needs no prime — the reactive local
      // scroll in MessageList (keyed on the active match id) positions it
      // without touching the message window. Only escalate genuine off-window
      // matches to the heavier jump/prime path.
      if (loadedMessageIds.has(messageId)) return;
      onJumpToMessage?.({
        workspaceId: conversation.workspace_id ?? undefined,
        channelId: conversation.id,
        messageId,
        // Main-stream ensure-visible: prime + locate in THIS already-open
        // channel without a route change, so an open thread side panel isn't
        // collapsed (shiki/Cindy #task:1335).
        preserveSidePanel: true,
      });
    },
    [loadedMessageIds, onJumpToMessage, conversation.workspace_id, conversation.id],
  );
  const find = useInlineFindController({
    conversationId: conversation.id,
    stream: "mainline",
    onNavigate: inlineFindNavigate,
    // Gate the QUERY SOURCE, not just the toggle: a non-member must never reach
    // the member-only /api/search, and a downgrade while open force-clears it.
    enabled: findAvailable,
  });
  // ⌘F opens the find. Channel is the primary pane, so it also claims ⌘F when
  // focus is nowhere specific (see useInlineFindHotkey).
  const findRootRef = useRef<HTMLElement>(null);
  // Scopes the text-selection Quote/Copy toolbar to this channel's message
  // list (#task:1544) so a selection routes to the main composer.
  const messageAreaRef = useRef<HTMLDivElement>(null);
  useInlineFindHotkey({
    rootRef: findRootRef,
    enabled: findAvailable,
    isPrimary: true,
    onOpen: find.openFind,
  });

  // Compact iOS draws this header natively; the page keeps every state and
  // handler, and the web header and tab strip step aside.
  const nativeBarAvailable = useNativeBarPlatform();
  const channelVisibility = conversation.visibility ?? detailVisibility;
  const fixedWorkspaceConversation =
    !isDirectPair &&
    conversation.workspace_id !== null &&
    conversation.roster_policy === "fixed" &&
    channelVisibility !== "public" &&
    gate.allowMemberEffects;
  const workspaceDirectory = useWorkspaces({ enabled: fixedWorkspaceConversation });
  // Fixed conversations in a personal home are always private, even when the
  // pane's carrier omits visibility. The conversation supplies its own workspace ID.
  const fixedWorkspace = fixedWorkspaceConversation
    ? (workspaceDirectory.data?.find((workspace) => workspace.id === conversation.workspace_id) ??
      null)
    : undefined;
  const agentHome = fixedWorkspace && isAgentSpace(fixedWorkspace) ? fixedWorkspace : undefined;
  const composerDir = composerDirectory(paneMode, {
    workspaceName,
    hasChannelNamespace,
    fixedWorkspace,
  });
  const headerTitle = agentHome
    ? agentHomeConversationTitle(
        agentHome.name,
        conversation.title,
        agents.find((agent) => agent.id === agentHome.owner_agent_id),
      )
    : conversation.title;
  const nativeTitle = showThreadHeader ? (parentTitle ?? headerTitle) : headerTitle;
  const counterpart = paneMode.kind === "direct_message" ? paneMode.counterpart : null;
  const scopeAgent =
    !onCloseChild &&
    !conversation.read_only &&
    counterpart?.kind === "agent" &&
    counterpart.status === "active"
      ? agents.find((a) => a.id === counterpart.id)
      : undefined;

  // A deleted counterpart is absent from the sidebar, so the existing title
  // provides access to tasks retained in that private conversation.
  const canOpenHistoricalTasks =
    !onCloseChild &&
    counterpart?.status === "deleted" &&
    conversation.read_only === true &&
    gate.allowMemberEffects;
  const openHistoricalTasks = () => nav.go(routes.tasks({ directConversationId: conversation.id }));
  const settingsLabel = t(
    agentHome ? "conversationShell.privateChatSettings" : "conversationShell.channelSettings",
  );
  const historicalTasksLabel = t("taskPage.viewConversationTasks");
  const nativeTitleIcon = useHeaderIdentityIcon(
    paneCaps.headerIdentity,
    counterpart,
    channelVisibility,
  );
  // A pair's title opens its counterpart, as the web header's face does.
  const openCounterpart =
    counterpart?.status === "active"
      ? counterpart.kind === "agent"
        ? {
            hint: t("conversationShell.opensActivity"),
            run: () => {
              focusAgentSideSection(counterpart.id, "activity");
              nav.openAgentPanel(counterpart.id);
            },
          }
        : {
            hint: t("conversationShell.opensProfile"),
            run: () => nav.openHumanPanel(counterpart.id),
          }
      : null;
  const titleAction = showThreadHeader
    ? null
    : canOpenSettings
      ? t(
          agentHome
            ? "conversationShell.privateChatSettings"
            : "conversationShell.opensChannelSettings",
        )
      : canOpenHistoricalTasks
        ? historicalTasksLabel
        : (openCounterpart?.hint ?? null);
  const locale = useLocale();
  const nativeBar = useMemo<PageBarDeclaration | null>(() => {
    if (!nativeBarAvailable) {
      return null;
    }

    const actions = [
      rosterTarget !== null
        ? {
            id: "members",
            label: t("conversationShell.memberDirectoryTitle"),
            icon: iconMarkup(MembersIcon),
          }
        : null,
      findAvailable
        ? {
            id: "find",
            label: t("common.search"),
            accessibilityLabel: searchLabel,
            icon: iconMarkup(SearchIcon),
            selected: find.open,
          }
        : null,
      onToggleFullscreen
        ? {
            id: "fullscreen",
            label: isFullscreen
              ? t("conversationShell.exitFullScreen")
              : t("conversationShell.fullScreen"),
            icon: iconMarkup(isFullscreen ? CollapseIcon : ExpandIcon),
          }
        : null,
      onCloseChild ? { id: "close", label: closeLabel, icon: iconMarkup(CloseIcon) } : null,
    ].filter((action) => action !== null);
    const conversationKindLabel = agentHome
      ? t("conversationShell.privateChat")
      : paneMode.kind === "direct_message"
        ? t("messages.directMessage")
        : paneMode.kind === "workspace_channel"
          ? t("messages.channel")
          : undefined;

    return {
      title: nativeTitle,
      subtitle: isArchived
        ? t("common.archived")
        : closed
          ? t("conversationShell.closed")
          : showThreadHeader
            ? t("conversationShell.thread")
            : conversationKindLabel,
      titleAction,
      titleIcon: titleAction
        ? agentHome
          ? { glyph: iconMarkup(DirectMessageIcon) }
          : nativeTitleIcon
        : undefined,
      actions: actions.length > 0 ? [actions] : [],
      overflow:
        onCloseChild && actions.length > 1
          ? { label: t("conversationShell.more"), icon: iconMarkup(MoreIcon) }
          : undefined,
      tabs: showDocumentStrip
        ? tabController.tabs.map((tab) => {
            const key = tabKey(tab);
            const { icon, label } = tabPresentation(tab);
            return {
              id: key,
              label,
              icon: iconMarkup(icon),
              selected: key === tabController.activeKey,
              closeLabel: isRemovable(tab) ? t("conversationShell.remove") : null,
            };
          })
        : null,
      addTabs: null,
    };
  }, [
    locale,
    nativeBarAvailable,
    rosterTarget,
    nativeTitle,
    findAvailable,
    find.open,
    onToggleFullscreen,
    onCloseChild,
    isFullscreen,
    closeLabel,
    isArchived,
    closed,
    showThreadHeader,
    agentHome,
    paneMode.kind,
    titleAction,
    nativeTitleIcon,
    showDocumentStrip,
    tabController.tabs,
    tabController.activeKey,
  ]);
  const native = useNativeBar(nativeBar, {
    title: () => {
      if (canOpenSettings && !showThreadHeader) {
        toggleHeaderSettings();
      } else if (canOpenHistoricalTasks) {
        openHistoricalTasks();
      } else {
        openCounterpart?.run();
      }
    },
    action: ({ id }) => {
      if (id === "members" && rosterTarget !== null) {
        nav.toConversationMembers(rosterTarget);
      } else if (id === "find") {
        if (find.open) {
          find.close();
        } else {
          find.openFind();
        }
      } else if (id === "fullscreen") {
        onToggleFullscreen?.();
      } else if (id === "close") {
        onCloseChild?.();
      }
    },
    tab: ({ id }) => tabController.setActive(id),
    closeTab: ({ id }) => tabController.closeTab(id),
    moveTab: ({ id, to }) => {
      const from = tabController.tabs.findIndex((tab) => tabKey(tab) === id);
      if (from >= 0 && to >= 0 && to < tabController.tabs.length) {
        tabController.reorder(from, to);
      }
    },
  });
  const nativeHeader = native.active;
  const delegableMessages = useMemo(
    () =>
      visibleMessages
        .filter(isCommittedMessage)
        .filter((m) => m.from_kind !== "system" && m.conversation_id === conversation.id)
        .slice(-35)
        .reverse(),
    [visibleMessages, conversation.id],
  );
  const attention = useAttentionQuery({
    ...projectAttention(groupId ?? ""),
    enabled: canViewCollaboration && live && chatSurfaceActive && !compact,
  });

  const recentLead = visibleMessages
    .filter(isCommittedMessage)
    .slice()
    .reverse()
    .find((m) => m.conversation_id === conversation.id && readLeadAgentId(m));
  const activeTree = attention.isError
    ? undefined
    : attention.data?.sources.find((source) => source.channel_id === conversation.id);
  const hint = activeTree
    ? { id: activeTree.source, conversation_id: conversation.id }
    : recentLead;
  const viewTree = () => {
    if (activeTree && activeTree.source !== recentLead?.id) {
      setLeadSource(null);
      setTree(activeTree);
      collaborationWorkspace?.open(activeTree.source);
    } else if (recentLead) openLeadCollaboration(recentLead);
  };
  const groupAgents = agents.filter((a) => channelAgents.some((m) => m.agent_id === a.id));
  const leadCandidates =
    canDispatch &&
    !isDirectPair &&
    (!fixedWorkspaceConversation || (!!fixedWorkspace && !agentHome))
      ? groupAgents.filter((agent) => agent.materialization_status === "active")
      : undefined;
  const renderDelegation = (source: MessageDto, lead: boolean) =>
    groupId && onOpenTask ? (
      <DelegationDialog
        key={source.id}
        project={groupId}
        channel={conversation.id}
        initial={source}
        canManage={canManageDispatch}
        keepCollaborationOpen={lead}
        messages={delegableMessages}
        agents={groupAgents}
        membersState={
          agentDirectory.isError || channelRoster.isError
            ? "error"
            : agentDirectory.isPending || channelRoster.isPending
              ? "loading"
              : "ready"
        }
        retryMembers={() => {
          void agentDirectory.refetch();
          void channelRoster.refetch();
        }}
        avatars={agentAvatarUrls}
        close={() => {
          if (lead) {
            collaborationWorkspace?.close();
            setLeadSource(null);
          } else {
            setDispatchSource(null);
          }
        }}
        openTask={openTaskFromChat}
        openThread={
          onOpenThread
            ? (message, jumpToMessageId) =>
                openThreadFromChat(
                  message.thread_root_id ?? message.id,
                  jumpToMessageId ?? (message.thread_root_id ? message.id : undefined),
                )
            : undefined
        }
      />
    ) : null;
  const leadPanel =
    canViewCollaboration &&
    leadSource &&
    leadSource.conversation_id === conversation.id &&
    collaborationWorkspace?.sourceId === leadSource.id &&
    collaborationWorkspace.slot
      ? createPortal(renderDelegation(leadSource, true), collaborationWorkspace.slot)
      : null;
  const manualPanel =
    canDispatch && dispatchSource?.conversation_id === conversation.id
      ? renderDelegation(dispatchSource, false)
      : null;
  const canOpenLeadCollaboration = canViewCollaboration && live && chatSurfaceActive;
  const openLeadCollaboration = useEventCallback((message: MessageDto) => {
    if (
      !canOpenLeadCollaboration ||
      !findRootRef.current?.isConnected ||
      message.conversation_id !== conversation.id
    )
      return;
    setTree(null);
    setLeadSource(message);
    collaborationWorkspace?.open(message.id);
  });
  return (
    <TaskRefContextProvider value={taskRefContext}>
      <ConversationPaneCapabilitiesProvider value={paneCaps}>
        <MessageDelegationContext.Provider value={canDispatch ? setDispatchSource : null}>
          <LeadCollaborationContext.Provider
            value={canOpenLeadCollaboration ? openLeadCollaboration : null}
          >
            <div
              className="relative flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden"
              data-project-conversation={groupId && canPreviewAttachments ? "" : undefined}
            >
              <main
                ref={findRootRef}
                data-panel="chat"
                className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
                style={paneChrome}
              >
                <FloatingPaneChrome clearance="scroller">
                  {nativeHeader ? (
                    native.clearance
                  ) : (
                    <header
                      data-conversation-header
                      className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border-subtle px-4"
                    >
                      <MobileNavigationSlot />
                      {showThreadHeader ? (
                        <>
                          <ThreadIcon className="size-4 shrink-0 text-text-muted" />
                          <span
                            data-conversation-title
                            className="min-w-0 truncate font-serif text-base font-semibold text-text-primary"
                          >
                            {/* A thread is a reply-cluster, not a channel: the
                    `ThreadIcon` above is its identity glyph, so the
                    channel `#` (`[data-conversation-hash-icon]`) does NOT
                    belong here — only true channel/DM headers carry it
                    (shiki, #task:1373). */}
                            {parentTitle ?? conversation.title}
                          </span>
                          {onJumpToOriginal && anchorMessageId ? (
                            <button
                              type="button"
                              onClick={() => onJumpToOriginal(anchorMessageId)}
                              className="text-xs text-accent hover:underline"
                              title={t("conversationShell.jumpToTheSource")}
                            >
                              {t("conversationShell.viewInChannel")}
                            </button>
                          ) : null}
                        </>
                      ) : (
                        <>
                          {/* Workspace channels use their visibility glyph; a direct pair uses its counterpart. */}
                          {canOpenSettings || canOpenHistoricalTasks ? (
                            <button
                              type="button"
                              data-conversation-title-button
                              onClick={canOpenSettings ? toggleHeaderSettings : openHistoricalTasks}
                              aria-label={canOpenSettings ? settingsLabel : historicalTasksLabel}
                              aria-description={headerTitle}
                              aria-expanded={canOpenSettings ? settingsActive : undefined}
                              title={canOpenSettings ? settingsLabel : historicalTasksLabel}
                              className="focus-outline flex min-w-0 items-center gap-1 rounded-(--control-radius) pr-1.5 hover:bg-bg-hover"
                            >
                              <ConversationHeaderIdentity
                                identity={paneCaps.headerIdentity}
                                title={headerTitle}
                                counterpart={counterpart}
                                visibility={channelVisibility}
                                agentPrivateChat={!!agentHome}
                              />
                              {canOpenSettings && (
                                <ChevronDownIcon
                                  aria-hidden
                                  className="size-3 shrink-0 text-text-muted"
                                />
                              )}
                            </button>
                          ) : (
                            <ConversationHeaderIdentity
                              identity={paneCaps.headerIdentity}
                              title={headerTitle}
                              visibility={channelVisibility}
                              counterpart={counterpart}
                              agentPrivateChat={!!agentHome}
                            />
                          )}
                          {parentTitle ? (
                            <span className="flex min-w-0 items-center gap-1 truncate text-xs text-text-muted">
                              <ThreadIcon className="size-3 shrink-0 text-text-muted/60" />
                              <span className="truncate">
                                {t("conversationShell.threadOf", { title: parentTitle })}
                              </span>
                            </span>
                          ) : null}
                        </>
                      )}
                      {headerRunning ? (
                        <span className="flex shrink-0 animate-in fade-in-0 motion-reduce:animate-none">
                          <RunSpinner
                            label={t("conversationShell.agentsRunning")}
                            className="size-3.5 text-text-secondary"
                          />
                        </span>
                      ) : null}
                      {closed ? (
                        <span className="rounded-full bg-bg-elevated px-2 py-0.5 text-(length:--text-badge) uppercase tracking-wider text-text-muted">
                          {t("conversationShell.closed2")}
                        </span>
                      ) : null}
                      {isArchived ? (
                        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-(length:--text-badge) uppercase tracking-wider text-accent">
                          {t("conversationShell.archived")}
                        </span>
                      ) : null}

                      <div
                        data-channel-actions
                        className={cn(
                          "ml-auto flex shrink-0 items-center gap-1.5",
                          compact && "glass-surface",
                        )}
                      >
                        {hint && canOpenLeadCollaboration && !compact && (
                          <CollaborationHint source={hint} open={viewTree} />
                        )}
                        {scopeAgent && (
                          <span className="whitespace-nowrap text-xs text-text-secondary">
                            {t(
                              scopeAgent.session_scope === "agent"
                                ? "chat.sharedContext"
                                : "chat.localContext",
                            )}
                          </span>
                        )}
                        {rosterTarget !== null ? (
                          <MemberStrip
                            channelId={rosterTarget}
                            onOpenMembers={() => nav.toConversationMembers(rosterTarget)}
                          />
                        ) : null}
                        {findAvailable ? (
                          <button
                            type="button"
                            data-sticker
                            data-sticker-size="md"
                            data-sticker-tone="neutral"
                            onClick={find.open ? find.close : find.openFind}
                            aria-label={searchLabel}
                            aria-pressed={find.open}
                            title={searchLabel}
                            className={
                              "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) " +
                              (find.open
                                ? "bg-bg-hover text-text-primary"
                                : "text-text-secondary hover:bg-bg-hover hover:text-text-primary")
                            }
                          >
                            <SearchIcon className="size-3.5" />
                          </button>
                        ) : null}
                        {onToggleFullscreen ? (
                          <button
                            type="button"
                            data-sticker
                            data-sticker-size="md"
                            data-sticker-tone="neutral"
                            onClick={onToggleFullscreen}
                            aria-label={
                              isFullscreen
                                ? t("conversationShell.exitFullScreen")
                                : t("conversationShell.fullScreen")
                            }
                            title={
                              isFullscreen
                                ? t("conversationShell.exitFullScreen")
                                : t("conversationShell.fullScreen")
                            }
                            className="flex size-7 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                          >
                            {isFullscreen ? (
                              <CollapseIcon className="size-3.5" />
                            ) : (
                              <ExpandIcon className="size-3.5" />
                            )}
                          </button>
                        ) : null}
                        {onCloseChild ? (
                          <button
                            type="button"
                            data-sticker
                            data-sticker-size="md"
                            data-sticker-tone="neutral"
                            onClick={onCloseChild}
                            aria-label={closeLabel}
                            title={closeLabel}
                            className="flex size-7 shrink-0 items-center justify-center rounded text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                          >
                            <CloseIcon className="size-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </header>
                  )}

                  {/* The tab strip opens when a message attachment is previewed. */}
                  {showDocumentStrip && !nativeHeader ? (
                    <ConversationTabBar
                      tabs={tabController.tabs}
                      activeKey={tabController.activeKey}
                      onActivate={tabController.setActive}
                      onReorder={tabController.reorder}
                      onClose={tabController.closeTab}
                    />
                  ) : null}
                </FloatingPaneChrome>

                {/* Inline find bar (#task:1335) — a header OVERLAY, not a flex sibling of
          the message list. Anchored just below the h-12 header (`top-12`, or
          below the header + tab strip when it shows) and taken out of flow
          (`absolute`) so opening / closing / typing NEVER changes the scroll
          container's height → no list reflow / flicker (shiki: 搜索框不应挤压
          对话流、不应触发重渲染). It only drives the search controller + this
          overlay; the message window is untouched until the user navigates to a
          match (ensure-visible below). */}
                {findAvailable && find.open && chatSurfaceActive ? (
                  <div
                    data-find-overlay
                    className={`absolute inset-x-0 z-(--z-sticky) ${
                      showDocumentStrip
                        ? "top-[calc(var(--conversation-header-height,3rem)+var(--conversation-tab-strip-height))]"
                        : "top-[var(--conversation-header-height,3rem)]"
                    }`}
                  >
                    <InlineFindBar
                      controller={find}
                      onOpenAdvanced={() =>
                        onOpenAdvancedSearch?.({
                          query: find.query,
                          workspaceId: conversation.workspace_id ?? undefined,
                          // A pair has no workspace to hand over, so it hands over the
                          // counterpart instead — otherwise the advanced panel opened
                          // from a DM carried NO seed at all and kept whatever workspace
                          // filter the session had, which filtered the DM's own results
                          // away (#task:2114).
                          sender:
                            paneMode.kind === "direct_message"
                              ? directPairSenderSeed(paneMode.counterpart)
                              : undefined,
                        })
                      }
                      placeholder={searchLabel}
                    />
                  </div>
                ) : null}

                <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                  {/* Message area + activity dock share a relative box so the dock
            can float out-of-flow at the bottom (above the composer). The
            scroller's viewport height never changes when the dock shows /
            hides / grows — no content judder. */}
                  <div
                    ref={messageAreaRef}
                    className="relative flex min-h-0 min-w-0 flex-1 flex-col"
                  >
                    <MessageList
                      directory={composerDir}
                      channelId={conversation.id}
                      workspaceId={conversation.workspace_id}
                      onLocateOffWindow={inlineFindNavigate}
                      {...messageWindow.listProps}
                      canReact={!closed && !isArchived && gate.allowMutations}
                      canSave={gate.allowMutations}
                      canParticipate={gate.allowMemberEffects}
                      canMutateLinkedTask={!closed && !isArchived && gate.allowMutations}
                      agentAvatarUrls={agentAvatarUrls}
                      leadingSlot={
                        anchor ? (
                          <QuotedMessagePreview
                            quoteMessage={anchor}
                            onJumpToOriginal={
                              onJumpToOriginal && anchorMessageId
                                ? () => onJumpToOriginal(anchorMessageId)
                                : undefined
                            }
                          />
                        ) : null
                      }
                      highlightedMessageId={highlightedMessageId ?? null}
                      onOpenThread={onOpenThread ? openThreadFromChat : undefined}
                      onReply={
                        quotesEnabled &&
                        paneMode.kind === "workspace_channel" &&
                        gate.showComposer &&
                        !closed &&
                        !isArchived
                          ? onReply
                          : undefined
                      }
                      onOpenQuote={onJumpToMessage ? openQuote : undefined}
                      threadUnreadByRoot={threadUnreadByRoot}
                      conversationRefsById={conversationRefsById}
                      onOpenConversationRef={onOpenConversationRef}
                      onOpenAttachment={canPreviewAttachments ? handleOpenAttachment : undefined}
                      onOpenChannelRef={
                        // A `#channel` chip resolves inside a workspace, so a
                        // workspace-less pane offers no navigation for one (it still
                        // renders as muted text, exactly like an unresolvable ref).
                        onOpenChannelRef && paneCaps.workspaceScope !== null
                          ? handleOpenChannelRef
                          : undefined
                      }
                      searchQuery={find.highlightQuery}
                      searchActiveMessageId={find.activeMessageId}
                      surfaceActive={chatSurfaceActive}
                    />
                    <SelectionQuoteToolbar
                      boundaryRef={messageAreaRef}
                      draftKey={conversation.id}
                    />
                  </div>

                  {gate.showComposer ? (
                    <Composer
                      key={conversation.id}
                      conversationId={conversation.id}
                      directory={composerDir}
                      replyRef={replyRef}
                      leadAgents={leadCandidates}
                      personalHome={!!agentHome}
                      disabled={closed}
                      archived={isArchived}
                      // A pair whose counterpart principal is gone: writes can never
                      // succeed again, which is not the same fact as `closed` and must not
                      // borrow its copy.
                      readOnly={conversation.read_only === true}
                      covered={!chatSurfaceActive || !live}
                    />
                  ) : gate.showJoin ? (
                    // Resolved non-member browsing a public channel: Join replaces the
                    // composer. `unknown` (membership still resolving) shows NEITHER — a
                    // neutral state — so we never flash a Join affordance we might revoke.
                    <ChannelJoinBar
                      onJoin={() => joinChannel.mutate(conversation.id)}
                      joining={joinChannel.isPending}
                      channelTitle={conversation.title}
                    />
                  ) : null}

                  {activeAttachmentTab ? (
                    <div
                      data-conversation-overlay
                      className="absolute inset-0 z-(--z-raised) bg-(--pane-bg,var(--bg-base))"
                    >
                      <ChannelAttachmentTab
                        key={activeAttachmentTab.attachmentId}
                        attachmentId={activeAttachmentTab.attachmentId}
                        filename={activeAttachmentTab.filename}
                        contentType={activeAttachmentTab.contentType}
                      />
                    </div>
                  ) : null}
                </div>
              </main>
            </div>
            {manualPanel}
            {leadPanel}
            {tree &&
              groupId &&
              tree.channel_id === conversation.id &&
              collaborationWorkspace?.slot &&
              collaborationWorkspace.sourceId === tree.source &&
              createPortal(
                <ProjectWorkTree
                  key={tree.source}
                  project={groupId}
                  item={tree}
                  source={tree.source}
                  openTask={openTaskFromChat}
                  jump={(id) => openThreadFromChat(tree.source, id)}
                />,
                collaborationWorkspace.slot,
              )}
          </LeadCollaborationContext.Provider>
        </MessageDelegationContext.Provider>
      </ConversationPaneCapabilitiesProvider>
    </TaskRefContextProvider>
  );
}
