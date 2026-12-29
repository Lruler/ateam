import "./lead-collaboration-panel.css";
import { useEffect, useId, useRef, useState } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  type AgentDto,
  type MessageDelegationResult,
  type MessageDto,
} from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { Button } from "@/components/ui/button";
import { fetchMessagesWindow } from "@/features/channels/message-window-read";
import { getCurrentUserId } from "@/features/session/current-user";
import { ArrowUpRightIcon, CloseIcon, ThreadIcon, UserIcon } from "@/icons";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { plainTextFromMarkdown } from "@/lib/plain-text-from-markdown";
import {
  leadPhaseLabels,
  leadTaskGroup,
  leadTaskGroups,
  ownsOriginalDelivery,
  type LeadTaskGroup,
} from "./lead-collaboration-state";
import { LeadCollaborationGraph, leadAssignmentStatus } from "./lead-collaboration-graph";
import { kickoffProposalKey, readLeadDraft } from "./lead-proposal";
import {
  leadCollaborationKey,
  useLeadCollaboration,
  useLeadCollaborationEvents,
} from "./use-lead-collaboration";

type Assignment = MessageDelegationResult["assignments"][number];

const groupLabels = {
  waiting: "conversationShell.workWaiting",
  queued: "conversationShell.taskDue",
  active: "conversationShell.leadTasksActive",
  review: "conversationShell.taskReview",
  done: "conversationShell.leadTasksDone",
  attention: "conversationShell.leadTasksAttention",
  closed: "tasks.closed",
} as const;

const failureCopy = {
  invalid_lead_proposal: "conversationShell.leadCouldNotSplit",
  lead_delivery_failed: "conversationShell.leadDeliveryFailed",
  lead_turn_finished_without_plan: "conversationShell.leadCouldNotSplit",
  legacy_lead_retry_required: "conversationShell.leadLegacyRetry",
  lead_unavailable: "conversationShell.leadRequestUnavailable",
  assignee_cannot_claim: "conversationShell.dispatchCannotClaim",
  assignee_not_conversation_member: "conversationShell.dispatchNotAvailable",
  not_conversation_member: "conversationShell.dispatchNotAvailable",
  conversation_readonly: "conversationShell.dispatchNotAvailable",
  delegation_conflict: "conversationShell.dispatchConflict",
} as const;

const viewLabels = {
  graph: "conversationShell.leadGraphView",
  list: "conversationShell.leadGraphList",
} as const;

type Props = {
  source: MessageDto;
  leadId: string;
  canManage: boolean;
  keepOpenOnNavigate?: boolean;
  project: string;
  agents: AgentDto[];
  avatars: ReadonlyMap<string, string | null>;
  close: () => void;
  openTask: (id: string) => void;
  openThread?: (message: MessageDto, jumpToMessageId?: string) => void;
  openManual: () => void;
};

export function LeadCollaborationPanel({
  source,
  leadId,
  canManage,
  keepOpenOnNavigate = false,
  project,
  agents,
  avatars,
  close,
  openTask,
  openThread,
  openManual,
}: Props) {
  const qc = useQueryClient();
  const query = useLeadCollaboration(source.conversation_id, source.id);
  useLeadCollaborationEvents(source.conversation_id, source.id);
  const leadState = query.data?.lead;
  const assignments = query.data?.assignments ?? [];
  const memberById = new Map(agents.map((agent) => [agent.id, agent]));
  const lead = memberById.get(leadId);
  const [view, setView] = useState<keyof typeof viewLabels>("graph");
  const [filter, setFilter] = useState<LeadTaskGroup | null>(null);
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  useEffect(() => closeButton.current?.focus({ preventScroll: true }), []);
  function closePanel() {
    close();
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
  }
  const retry = useMutation({
    mutationFn: () =>
      api(apiPaths.messageDelegationRetry(source.conversation_id, source.id), { method: "POST" }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: leadCollaborationKey(source.conversation_id, source.id) }),
        qc.invalidateQueries({ queryKey: ["tasks", "board"] }),
        qc.invalidateQueries({ queryKey: ["workspaces", project, "team-activity"] }),
      ]),
  });
  const retryDelivery = useMutation({
    mutationFn: (taskId: string) =>
      api(
        apiPaths.messageDelegationRetry(source.conversation_id, source.id) +
          "?" +
          new URLSearchParams({ task_id: taskId }),
        { method: "POST" },
      ),
    onSettled: () =>
      qc.invalidateQueries({
        queryKey: leadCollaborationKey(source.conversation_id, source.id),
      }),
  });

  const status = leadState?.status;
  const proposalId = leadState?.status === "proposal_ready" ? (leadState.message_id ?? null) : null;
  const proposal = useQuery({
    queryKey: ["lead-plan-reply", source.conversation_id, source.id, proposalId],
    queryFn: proposalId
      ? async ({ signal }) => {
          const page = await fetchMessagesWindow({
            conversationId: source.conversation_id,
            threadRootId: source.id,
            aroundMessageId: proposalId,
            limit: 1,
            signal,
          });
          return page.messages.find((message) => message.id === proposalId) ?? null;
        }
      : skipToken,
    retry: false,
  });
  const planned = proposal.data
    ? readLeadDraft(
        proposal.data,
        {
          lead: leadId,
          channel: source.conversation_id,
          root: source.id,
          ref: kickoffProposalKey(source.id, leadId),
          seq: source.seq,
        },
        new Set(memberById.keys()),
      )
    : null;
  const canRecover = status === "proposal_ready" || status === "failed";
  const reason = leadState?.error;
  const failure =
    reason && Object.hasOwn(failureCopy, reason)
      ? failureCopy[reason as keyof typeof failureCopy]
      : null;
  const viewerId = getCurrentUserId();
  const isRequester = canManage && viewerId !== null && source.from_user_id === viewerId;
  const canContinue = isRequester && canRecover;
  const failedDeliveries = isRequester
    ? assignments.filter(
        (row) => ownsOriginalDelivery(row) && row.status === "todo" && row.delivery === "failed",
      )
    : [];
  const grouped = leadTaskGroups
    .map((group) => ({
      group,
      count: assignments.filter((row) => leadTaskGroup(row) === group).length,
    }))
    .filter(({ count }) => count > 0);
  const activeFilter = grouped.some(({ group }) => group === filter) ? filter : null;
  const visibleAssignments = activeFilter
    ? assignments.filter((row) => leadTaskGroup(row) === activeFilter)
    : assignments;
  const numberFinished = grouped.find(({ group }) => group === "done")?.count ?? 0;
  const stateLabel = status ? leadPhaseLabels[status] : "conversationShell.leadWaitingForProgress";
  const showAttention = status === "awaiting_alignment" || canRecover;
  const followThread =
    openThread &&
    ((jumpToMessageId?: string) => {
      if (!keepOpenOnNavigate) close();
      openThread(source, jumpToMessageId);
    });
  const followTask = (id: string) => {
    if (!keepOpenOnNavigate) close();
    openTask(id);
  };
  const switchView = query.data && (
    <div
      className="lead-collaboration-view"
      role="group"
      aria-label={t("conversationShell.leadMilestones")}
    >
      {(Object.keys(viewLabels) as (keyof typeof viewLabels)[]).map((kind) => (
        <button key={kind} type="button" aria-pressed={view === kind} onClick={() => setView(kind)}>
          {t(viewLabels[kind])}
        </button>
      ))}
    </div>
  );

  return (
    <aside
      className="lead-collaboration-panel"
      data-lead-collaboration
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          closePanel();
        }
      }}
    >
      <header className="lead-collaboration-header">
        <h2 id={titleId} className={keepOpenOnNavigate && switchView ? "sr-only" : undefined}>
          <span className="ateam-magic-mark" aria-hidden="true" />
          {t("conversationShell.leadRequestCard")}
        </h2>
        {keepOpenOnNavigate && switchView}
        {!keepOpenOnNavigate && (
          <button
            ref={closeButton}
            type="button"
            className="lead-panel-icon-button"
            aria-label={t("common.close")}
            onClick={closePanel}
          >
            <CloseIcon aria-hidden="true" />
          </button>
        )}
      </header>
      <div
        className="lead-collaboration-body"
        data-graph={(view === "graph" && !!query.data) || undefined}
      >
        <blockquote className="lead-collaboration-excerpt" dir="auto">
          {plainTextFromMarkdown(source.content) || t("conversationShell.attachments")}
        </blockquote>

        {query.isPending && (
          <p role="status" className="lead-collaboration-note">
            {t("common.loading")}
          </p>
        )}
        {query.isError && (
          <div role="alert" className="lead-collaboration-notice">
            <b>{t("conversationShell.dispatchReadFailed")}</b>
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        )}
        {query.isSuccess && showAttention && (
          <div
            className="lead-collaboration-notice"
            data-attention={showAttention || undefined}
            role="status"
          >
            <b>{t(stateLabel)}</b>
            {status === "awaiting_alignment" && followThread && isRequester && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => followThread(leadState?.message_id)}
              >
                {t("conversationShell.leadReplyInThread")}
              </Button>
            )}
            {status === "proposal_ready" &&
              (planned ? (
                <ul className="lead-collaboration-plan">
                  {planned.map((row) => {
                    const member = memberById.get(row.agent_id);
                    if (!member) return null;
                    return (
                      <li key={member.id}>
                        <AgentAvatar
                          runtime={member.runtime}
                          avatarObjectUrl={avatars.get(member.id)}
                          size={AVATAR_PX.md}
                          alt=""
                        />
                        <span className="lead-collaboration-task-name">
                          <b dir="auto">{row.title}</b>
                          <small dir="auto">{member.display_name || member.name}</small>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p>
                  {t(
                    proposalId && proposal.isPending
                      ? "common.loading"
                      : "conversationShell.leadPlanUnavailable",
                  )}
                  {proposal.isError && (
                    <button
                      type="button"
                      className="lead-collaboration-thread"
                      onClick={() => void proposal.refetch()}
                    >
                      {t("common.retry")}
                    </button>
                  )}
                </p>
              ))}
            {canContinue && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => retry.mutate()}
                disabled={retry.isPending}
              >
                {t(
                  retry.isPending
                    ? "conversationShell.sendingAssignments"
                    : status === "proposal_ready"
                      ? "conversationShell.leadContinueDispatch"
                      : "common.retry",
                )}
              </Button>
            )}
            {status === "failed" && failure && <p>{t(failure)}</p>}
            {retry.isError && <span role="alert">{t("conversationShell.dispatchFailed")}</span>}
          </div>
        )}

        {query.data && (!keepOpenOnNavigate || (view === "list" && followThread)) && (
          <div
            className="lead-collaboration-toolbar"
            data-embedded={keepOpenOnNavigate || undefined}
          >
            {!keepOpenOnNavigate && switchView}
            {view === "list" && followThread && (
              <button
                type="button"
                className="lead-collaboration-thread"
                onClick={() => followThread()}
              >
                <ThreadIcon aria-hidden="true" />
                {t("conversationShell.leadOpenSourceThread")}
              </button>
            )}
          </div>
        )}
        {failedDeliveries.map((row) => (
          <div className="lead-collaboration-notice" key={row.task_id} data-attention>
            <b dir="auto">
              #{row.task_number} {row.title}
            </b>
            <Button
              size="sm"
              variant="outline"
              disabled={retryDelivery.isPending}
              onClick={() => retryDelivery.mutate(row.task_id)}
            >
              {t("conversationShell.leadRetryDelivery")}
            </Button>
            {retryDelivery.isError && retryDelivery.variables === row.task_id && (
              <span role="alert">{t("conversationShell.dispatchFailed")}</span>
            )}
          </div>
        ))}
        {view === "graph" && query.data && (
          <LeadCollaborationGraph
            key={source.id}
            snapshot={query.data}
            requester={source.author?.display_name || source.author?.name}
            lead={lead}
            members={memberById}
            avatars={avatars}
            openTask={followTask}
            openThread={followThread}
          />
        )}
        {view === "list" && query.isSuccess && assignments.length === 0 && (
          <p className="lead-collaboration-note">{t(stateLabel)}</p>
        )}
        {view === "list" && assignments.length > 0 && (
          <section
            className="lead-collaboration-tasks"
            aria-label={t("conversationShell.leadTaskProgress")}
          >
            <div className="lead-collaboration-tasks-head">
              <h3>{t("conversationShell.leadTaskProgress")}</h3>
              <span>
                {t("conversationShell.leadCompletedTasks", {
                  n: numberFinished,
                  total: assignments.length,
                })}
              </span>
            </div>
            <div className="lead-collaboration-chart" aria-hidden="true">
              {grouped.map(({ group, count }) => (
                <i
                  key={group}
                  data-group={group}
                  data-muted={(activeFilter !== null && activeFilter !== group) || undefined}
                  style={{ flexGrow: count }}
                />
              ))}
            </div>
            <div
              className="lead-collaboration-filters"
              role="group"
              aria-label={t("conversationShell.leadTaskFilter")}
            >
              {grouped.map(({ group, count }) => (
                <button
                  type="button"
                  key={group}
                  data-group={group}
                  aria-pressed={activeFilter === group}
                  onClick={() => setFilter(activeFilter === group ? null : group)}
                >
                  <i aria-hidden="true" />
                  {t(groupLabels[group])} <b>{count}</b>
                </button>
              ))}
            </div>
            <ul className="lead-collaboration-task-list">
              {visibleAssignments.map((row) => (
                <li key={row.task_id}>
                  <AssignmentLink
                    row={row}
                    agent={
                      row.assignee_agent_id ? memberById.get(row.assignee_agent_id) : undefined
                    }
                    avatarUrl={row.assignee_agent_id ? avatars.get(row.assignee_agent_id) : null}
                    open={() => followTask(row.task_id)}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
        {status === "failed" && isRequester && query.isSuccess && (
          <button
            type="button"
            className="lead-collaboration-thread lead-collaboration-manual"
            onClick={openManual}
          >
            {t("conversationShell.manualPlan")}
          </button>
        )}
      </div>
    </aside>
  );
}

function AssignmentLink({
  row,
  agent,
  avatarUrl,
  open,
}: {
  row: Assignment;
  agent: AgentDto | undefined;
  avatarUrl: string | null | undefined;
  open: () => void;
}) {
  const group = leadTaskGroup(row);
  const assignee =
    agent?.display_name ||
    agent?.name ||
    (row.assignee_agent_id
      ? "Agent"
      : t(
          row.assignee_user_id
            ? "conversationShell.humanActor"
            : "conversationShell.unassignedWork",
        ));
  return (
    <button type="button" className="lead-collaboration-task" onClick={open} data-group={group}>
      {agent ? (
        <AgentAvatar
          runtime={agent.runtime}
          avatarObjectUrl={avatarUrl}
          size={AVATAR_PX.lg}
          alt=""
        />
      ) : (
        <span className="lead-collaboration-avatar">
          <UserIcon aria-hidden="true" />
        </span>
      )}
      <span className="lead-collaboration-task-name">
        <b dir="auto">{row.title}</b>
        <small dir="auto">
          {assignee} · #{row.task_number}
        </small>
      </span>
      <span className="lead-collaboration-task-status">{leadAssignmentStatus(row)}</span>
      <ArrowUpRightIcon className="lead-collaboration-task-arrow" aria-hidden="true" />
    </button>
  );
}
