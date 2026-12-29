import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import "./task-detail-panel.css";
import { paneChrome } from "@/components/layout/pane-chrome";
import {
  ArrowUpRightIcon,
  DirectMessageIcon,
  EditIcon,
  GroupChatIcon,
  MessageIcon,
  MoreIcon,
  TaskIcon,
} from "@/icons";
import { ChannelIcon } from "@/components/channel-icon";
import type { TaskDetailDto } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { MiniIconButton } from "@/features/tasks/components/mini-icon-button";
import {
  TaskPrivateEvidenceAction,
  TaskPrivateMessageAction,
  useTaskPrivateWorkTarget,
} from "@/features/tasks/components/task-private-work";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import { useThreadRoot } from "@/features/channels/message-window";
import { Markdown } from "@/features/messages/components/markdown";
import {
  failureCopy,
  InlineFieldEditor,
  useCanWriteTaskDetail,
  useTaskMetaRows,
  useTaskWriteSlot,
  type EditingField,
} from "@/features/tasks/components/task-detail-shared";
import { useTaskDetail } from "@/features/tasks/hooks/hooks";
import { TaskReview } from "@/features/tasks/components/task-review";
import { TaskHistorySection } from "@/features/tasks/components/task-history-section";
import { EventPerson } from "@/features/tasks/components/task-event-person";
import { TaskDetailFiles, type LineReference } from "@/features/tasks/components/task-detail-files";
import {
  canReferenceChange,
  useTaskExecutionEvidence,
} from "@/features/tasks/hooks/use-task-execution-evidence";
import {
  classifyTaskDetailFailure,
  resolveTaskDetailView,
  resolveTaskJumpTarget,
  type TaskDetailFailure,
  type TaskDetailView,
  type TaskJumpTarget,
} from "@/features/tasks/model/task-detail";
import { t } from "@/lib/i18n";
import { copy, deliveryUrl } from "@/features/workspaces/delivery-model";
import { useNav } from "@/router";

export interface TaskDetailPanelProps {
  /** Task identity to show. Never a summary DTO — the pane reads the
   *  authoritative detail itself (#task:1715), so a chip's stale card can't
   *  paint it. Non-null: the branch that renders this pane already gated on
   *  `?task=<id>` being present. */
  taskId: string;
  directConversationId?: string;
  /** Omitted when the pane is a pushed page whose navigation bar owns Back. */
  onClose?: () => void;
  /** Locates a viewer-authorized message in its own conversation or thread. */
  onJump?: (target: TaskJumpTarget) => void;
  focusOnMount?: boolean;
  /** Report whether an inline field editor is open (an UNSETTLED edit). The host
   *  reads this to gate its single request-close owner: a ✕ / ⌘W while editing
   *  must not unmount the pane before the blur-save settles (#task:1721). */
  onEditingChange: (editing: boolean) => void;
}

/** Task preview beside a board or conversation, or a pushed page on compact layouts. */
export function TaskDetailPanel({
  taskId,
  directConversationId,
  onClose,
  onJump,
  onEditingChange,
  focusOnMount = false,
}: TaskDetailPanelProps): JSX.Element {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focusOnMount) panel.current?.focus({ preventScroll: true });
  }, [focusOnMount]);
  const detailQuery = useTaskDetail(taskId, { enabled: true });
  const failure = detailQuery.isError ? classifyTaskDetailFailure(detailQuery.error) : null;
  const view = resolveTaskDetailView({ failure, detail: detailQuery.data, directConversationId });
  // The body this view paints, if any. `not_found` deliberately paints none even
  // when a stale one is still cached — the server has just disowned it.
  const painted =
    view.kind === "body" || view.kind === "body_with_retry" || view.kind === "body_stale"
      ? view.detail
      : null;

  const canWrite = useCanWriteTaskDetail(painted);
  const [draftField, setEditingField] = useState<EditingField>(null);
  const [reviewActive, setReviewActive] = useState(false);
  const editingField = canWrite ? draftField : null;
  // Snap back to read mode whenever the pane opens onto a different task (or
  // closes) so a stale inline draft never bleeds across tasks. Keys on the ID,
  // NOT the live detail — a task_changed refetch of the SAME task must not reset
  // an open editor and wipe the unsubmitted draft.
  useEffect(() => {
    setEditingField(null);
  }, [taskId, canWrite]);
  // Mirror the unsettled-edit signal up to the host's request-close owner. A
  // ref read at click/keypress time, so `null → non-null` doesn't re-render App;
  // the cleanup clears it on unmount so a torn-down pane never leaves the gate
  // stuck closed.
  useEffect(() => {
    onEditingChange(editingField !== null || reviewActive);
  }, [editingField, reviewActive, onEditingChange]);
  useEffect(() => () => onEditingChange(false), [onEditingChange]);

  const links =
    painted && editingField === null && !reviewActive ? (
      <TaskContextLinks detail={painted} onJump={onJump} />
    ) : null;

  return (
    <aside
      ref={panel}
      data-panel="side"
      data-task-detail-pane
      className="task-pane flex h-full w-full flex-col overflow-hidden"
      style={paneChrome}
      aria-label={t("tasks.taskDetail")}
      tabIndex={-1}
    >
      {/* The shared side-panel header, same primitive (and same title/subtitle
          idiom) the agent / thread / attachments panes use — so the close ✕ is
          the ONE `data-sticker-close` affordance poster stamps as a poster
          sticker, and the `h-12` height contract can't drift. Mirrors the
          attachments pane exactly: a static section label as the title, the
          entity's identity as the subtitle. */}
      <SidePanelHeader
        onClose={onClose}
        nativeBar={{
          title: t("tasks.task"),
          subtitle: painted ? `#${painted.task_number}` : undefined,
          titleAction: null,
          actions: [],
          tabs: null,
          addTabs: null,
        }}
      >
        <SidePanelHeaderTitle
          icon={<TaskIcon className="size-3.5 shrink-0 text-text-muted" aria-hidden />}
          title={t("tasks.task")}
          // The number, not the title — the task's own title lives in the body
          // with its edit pencil, so the header doesn't repeat it (shiki mockup
          // v2). Resolves with the read; blank until then, like the attachments
          // subtitle before its context loads.
          subtitle={painted ? `#${painted.task_number}` : ""}
        />
      </SidePanelHeader>
      <PaneContent
        view={view}
        onReviewChange={setReviewActive}
        reviewActive={reviewActive}
        editingField={editingField}
        onEditField={canWrite ? setEditingField : undefined}
        onStopEditing={() => setEditingField(null)}
        onRetry={() => void detailQuery.refetch()}
        links={links}
      />
    </aside>
  );
}

/**
 * Total `switch` over the resolved view — the only place that decides what the
 * pane shows. Adding a state to `TaskDetailView` breaks this exhaustively
 * instead of falling into whichever branch happens to come first.
 */
function PaneContent({
  view,
  editingField,
  reviewActive,
  onReviewChange,
  onEditField,
  onStopEditing,
  onRetry,
  links,
}: {
  view: TaskDetailView;
  editingField: EditingField;
  reviewActive: boolean;
  onReviewChange: (active: boolean) => void;
  onEditField?: (field: Exclude<EditingField, null>) => void;
  onStopEditing: () => void;
  onRetry: () => void;
  links: ReactNode;
}): JSX.Element | null {
  switch (view.kind) {
    case "loading":
      return <PaneStatePanel failure={null} />;
    case "not_found":
      return <PaneStatePanel failure="not_found" />;
    case "unreachable_empty":
      return <PaneStatePanel failure="unreachable" />;
    case "transient_empty":
      return <PaneStatePanel failure="transient" onRetry={onRetry} />;
    case "body":
    case "body_stale":
    case "body_with_retry":
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          {view.kind === "body_with_retry" && (
            <div className="flex flex-none items-center gap-3 border-b border-border-subtle px-4.5 py-2 text-xs text-text-muted">
              <span>{t("tasks.showingTheLastLoaded")}</span>
              <button
                type="button"
                onClick={onRetry}
                className="ml-auto shrink-0 rounded px-1 py-0.5 font-medium text-text-secondary underline-offset-2 hover:text-text-primary hover:underline focus-outline"
              >
                {t("common.retry")}
              </button>
            </div>
          )}
          <PaneBody
            key={view.detail.id}
            detail={view.detail}
            reviewActive={reviewActive}
            onReviewChange={onReviewChange}
            editingField={editingField}
            onEditField={onEditField}
            onStopEditing={onStopEditing}
            links={links}
          />
        </div>
      );
  }
}

/** Loading + the three failure tiers, in plain markup (no Radix Dialog to
 *  satisfy). Copy is the shared `FAILURE_COPY`, so the two surfaces word a
 *  failure identically. */
function PaneStatePanel({
  failure,
  onRetry,
}: {
  /** null → still loading. */
  failure: TaskDetailFailure | null;
  /** Only the transient tier gets one; the others have no local recovery. */
  onRetry?: () => void;
}): JSX.Element {
  if (failure === null) {
    return (
      <div
        role="status"
        aria-label={t("tasks.loadingTask")}
        className="min-h-0 flex-1 overflow-hidden px-4.5 py-4"
      >
        <div aria-hidden className="flex flex-col gap-4 motion-safe:animate-pulse">
          <div className="h-5 w-3/4 rounded-(--control-radius) bg-bg-elevated" />
          <div className="task-pane-meta items-center">
            {Array.from({ length: 6 }, (_, index) => (
              <Fragment key={index}>
                <div className="h-2.5 w-14 rounded-(--control-radius) bg-bg-elevated" />
                <div className="h-3 w-24 max-w-full rounded-(--control-radius) bg-bg-elevated" />
              </Fragment>
            ))}
          </div>
          <div className="flex flex-col gap-2">
            <div className="mb-1 h-2.5 w-20 rounded-(--control-radius) bg-bg-elevated" />
            <div className="h-3 w-full rounded-(--control-radius) bg-bg-elevated" />
            <div className="h-3 w-full rounded-(--control-radius) bg-bg-elevated" />
            <div className="h-3 w-2/3 rounded-(--control-radius) bg-bg-elevated" />
          </div>
        </div>
      </div>
    );
  }
  const copy = failureCopy()[failure];
  return (
    <div className="flex flex-col gap-1.5 px-4.5 py-6">
      <p className="text-sm font-semibold leading-snug text-text-primary">{copy.header}</p>
      <p className="text-sm text-text-muted">{copy.body}</p>
      {/* Retry ONLY for the transient tier: the query client is `retry: 1` with
          no focus refetch, so nothing else re-reads this. `not_found` is terminal
          and `unreachable` recovers through the app-status banner. */}
      {failure === "transient" && onRetry ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 self-start"
          onClick={onRetry}
        >
          {t("common.retry")}
        </Button>
      ) : null}
    </div>
  );
}

function PaneBody({
  detail,
  editingField,
  reviewActive,
  onReviewChange,
  onEditField,
  onStopEditing,
  links,
}: {
  /** The AUTHORITATIVE read — the body only mounts once it resolves, so there is
   *  no "paint the card's summary while the real values arrive" window. */
  detail: TaskDetailDto;
  editingField: EditingField;
  reviewActive: boolean;
  onReviewChange: (active: boolean) => void;
  onEditField?: (field: Exclude<EditingField, null>) => void;
  onStopEditing: () => void;
  links: ReactNode;
}): JSX.Element {
  // Title/content, status and assignee share ONE local write slot: while any is
  // open or in flight the others go inert (see `useTaskWriteSlot`).
  const slot = useTaskWriteSlot(detail.id, editingField);
  const busy = slot.busy || reviewActive;
  const rows = useTaskMetaRows({
    view: detail,
    canWrite: !!onEditField,
    accentDone: true,
    ...slot,
    busy,
  });
  const evidence = useTaskExecutionEvidence(detail);
  const [reference, refer] = useState<LineReference | null>(null);
  const privateTarget = useTaskPrivateWorkTarget(detail);
  const canQuote = !!onEditField && detail.status === "in_review" && privateTarget?.canMessage;
  // A deleted or replaced record must not silently change the selected feedback target.
  const missing =
    !!reference &&
    (!canQuote ||
      reference.recipient !== privateTarget?.agentId ||
      !evidence.changes.some(
        (change) =>
          change.id === reference.record &&
          change.path === reference.path &&
          canReferenceChange(change, reference.recipient),
      ));

  return (
    <div className="task-detail-body" data-scroll-root>
      <div className="task-detail-summary">
        {editingField === "title" ? (
          <InlineFieldEditor
            taskId={detail.id}
            field="title"
            initial={detail.title}
            onDone={onStopEditing}
            onCancel={onStopEditing}
          />
        ) : (
          <div className="flex min-w-0 items-start gap-2">
            <h1 className="task-detail-title" dir="auto">
              {detail.title}
            </h1>
            {onEditField && !busy ? (
              <MiniIconButton
                icon={EditIcon}
                label={t("tasks.editTitle")}
                className="mt-1"
                onClick={() => onEditField("title")}
              />
            ) : null}
          </div>
        )}
        <div className="task-detail-properties">
          {rows
            .filter(({ key }) => key === "status" || key === "assignee")
            .map((row) => (
              <div className="task-detail-property" key={row.key}>
                <span className="sr-only">{row.label}</span>
                <div className="task-detail-property-value">{row.value}</div>
                {row.error && <p className="text-xs text-error">{row.error}</p>}
              </div>
            ))}
          <TaskPrivateMessageAction detail={detail} disabled={busy} />
        </div>
      </div>
      {links}
      {onEditField && (
        <TaskReview
          detail={detail}
          disabled={slot.busy}
          onInteracting={onReviewChange}
          reference={reference}
          missingReference={missing}
          onClear={() => refer(null)}
        />
      )}

      <section className="task-detail-section">
        <div className="flex items-center gap-2">
          <h2>{t("tasks.description")}</h2>
          {onEditField && !busy && editingField !== "content" ? (
            <MiniIconButton
              icon={EditIcon}
              label={t("tasks.editDescription")}
              onClick={() => onEditField("content")}
            />
          ) : null}
        </div>
        {editingField === "content" ? (
          <InlineFieldEditor
            taskId={detail.id}
            field="content"
            initial={detail.content}
            onDone={onStopEditing}
            onCancel={onStopEditing}
          />
        ) : detail.content.trim() ? (
          <Markdown content={detail.content} taskReferences="raw" />
        ) : (
          <p className="text-sm italic text-text-muted">{t("tasks.noDescription")}</p>
        )}
      </section>

      <section className="task-detail-section" aria-label={t("taskPage.executionProgress")}>
        <h2>{t("taskPage.executionProgress")}</h2>
        {evidence.runs.length > 0 && (
          <ul className="task-detail-runs">
            {evidence.runs.map((run) => (
              <li key={`${run.agent_id}:${run.channel_id}:${run.started_at}`}>
                <div className="task-detail-run-label">
                  <EventPerson person={{ kind: "agent", id: run.agent_id, name: run.agentName }} />
                  <span className="task-detail-live" data-stage={run.status}>
                    {t(runLabels[run.status])}
                  </span>
                </div>
                {(run.tool || run.subject) && (
                  <p dir="auto">{[run.tool, run.subject].filter(Boolean).join(" · ")}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        {detail.status === "in_progress" &&
          evidence.available &&
          !evidence.isPending &&
          !evidence.isError &&
          evidence.runs.length === 0 && (
            <p className="task-detail-note">{t("taskPage.noLinkedRun")}</p>
          )}
        <TaskHistorySection taskId={detail.id} preview />
      </section>

      <TaskDetailFiles
        {...evidence}
        reference={reference}
        recipient={privateTarget?.agentId}
        onReference={canQuote && !slot.busy ? refer : undefined}
        onRetry={() => void evidence.refetch()}
        actions={<TaskPrivateEvidenceAction detail={detail} disabled={busy} />}
      />
      <dl className="task-detail-provenance">
        {rows
          .filter(({ key }) => key === "from" || key === "created" || key === "closed")
          .map((row) => (
            <div key={row.key}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

const runLabels = {
  starting: "taskPage.runStarting",
  thinking: "taskPage.runThinking",
  tool_running: "taskPage.runTool",
  waiting: "taskPage.runWaiting",
} as const;

export function TaskContextLinks({
  detail,
  onJump,
}: {
  detail: TaskDetailDto;
  onJump?: TaskDetailPanelProps["onJump"];
}) {
  const nav = useNav();
  const { place } = detail;
  const jump = onJump ? resolveTaskJumpTarget(detail) : null;
  const sourceRoot =
    detail.nav.kind === "source" && jump?.channelId === place.conversation_id && !jump.threadRootId
      ? jump.messageId
      : null;
  const { root, replyCount, isLoading } = useThreadRoot(place.conversation_id, sourceRoot);
  const resolvingDiscussion = sourceRoot !== null && isLoading;
  const workspaceId = place.kind === "workspace" ? place.workspace_id : undefined;
  const ConversationIcon = place.kind === "workspace" ? GroupChatIcon : DirectMessageIcon;
  const conversationAction = t(
    place.kind === "workspace" ? "taskPage.openGroup" : "taskPage.openDirectChat",
  );
  const goToConversation = () =>
    nav.navigate({ kind: "conversation", conversationId: place.conversation_id, workspaceId });
  const jumpLabel =
    detail.nav.kind === "source"
      ? t("taskPage.locateOriginalMessage")
      : t("tasks.viewInConversation");
  // Only the task's own conversation has a workspace coordinate for a
  // direct thread open. Other sources use the authorized message jump.
  const threadRootId =
    detail.nav.kind === "source" && jump?.channelId === place.conversation_id
      ? (jump.threadRootId ?? (root && replyCount > 0 ? sourceRoot : null))
      : null;
  const openDiscussion = threadRootId
    ? () =>
        nav.navigate({
          kind: "thread",
          rootMessageId: threadRootId,
          conversationId: place.conversation_id,
          workspaceId,
        })
    : null;
  const locateMessage = jump ? () => onJump?.(jump) : null;
  const primaryAction = openDiscussion ?? locateMessage ?? goToConversation;
  const primaryLabel = openDiscussion
    ? t("taskPage.viewDiscussion")
    : locateMessage
      ? jumpLabel
      : conversationAction;
  const sourceName = place.kind === "workspace" ? place.channel_name : t("taskPage.originalDirect");

  return (
    <div className="task-detail-links">
      <span className="task-detail-source" title={sourceName}>
        <ChannelIcon variant="utility" density="sm" aria-hidden />
        <span dir="auto">{sourceName}</span>
      </span>
      <div className="task-detail-source-actions">
        {workspaceId && (
          <Button
            variant="soft"
            size="xs"
            onClick={() => nav.go(deliveryUrl(workspaceId, { task_id: detail.id }))}
          >
            {copy("查看变更", "View change")} ↗
          </Button>
        )}
        {!resolvingDiscussion && (
          <Button
            type="button"
            variant="soft"
            size="xs"
            className="task-detail-source-button"
            data-task-open-thread={openDiscussion ? true : undefined}
            data-task-view-jump={!openDiscussion && locateMessage ? true : undefined}
            data-task-open-conversation={!locateMessage ? true : undefined}
            onClick={primaryAction}
          >
            {primaryLabel}
            <ArrowUpRightIcon aria-hidden />
          </Button>
        )}
        {locateMessage && (
          <AppDropdownMenu
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7"
                aria-label={t("taskPage.moreSourceActions")}
                title={t("taskPage.moreSourceActions")}
                data-task-source-menu
              >
                <MoreIcon aria-hidden />
              </Button>
            }
          >
            {(openDiscussion || resolvingDiscussion) && (
              <AppDropdownMenuItem icon={<MessageIcon aria-hidden />} onSelect={locateMessage}>
                {jumpLabel}
              </AppDropdownMenuItem>
            )}
            <AppDropdownMenuItem
              icon={<ConversationIcon aria-hidden />}
              onSelect={goToConversation}
            >
              {conversationAction}
            </AppDropdownMenuItem>
          </AppDropdownMenu>
        )}
      </div>
    </div>
  );
}
