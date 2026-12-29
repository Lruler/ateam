import { taskStatusLabel } from "@/features/tasks/components/task-status-badge";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  MessageDelegationResultSchema,
  type AgentDto,
  type MessageDto,
  type MessageDelegationResult,
} from "@ateam/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AVATAR_PX } from "@/components/avatar-scale";
import { AgentAvatar } from "@/components/agent-avatar";
import { api, ApiError } from "@/lib/api";
import { localeTag, t } from "@/lib/i18n";
import { leadTaskGroup } from "./lead-collaboration-state";
import { StepEditor, asSteps, type Step } from "./step-editor";
import { canDispatch, draftLines, MAX_DELEGATES, validDependencies } from "./draft";
import { LeadProposalControl } from "./lead-proposal-control";
import { LeadCollaborationPanel } from "./lead-collaboration-panel";
import { readLeadAgentId } from "./lead-proposal";
import { LeadCollaborationGraph } from "./lead-collaboration-graph";
import {
  leadCollaborationKey,
  useLeadCollaboration,
  useLeadCollaborationEvents,
} from "./use-lead-collaboration";
import { CheckIcon, ChevronDownIcon } from "@/icons";

function sourceByline(message: MessageDto) {
  const author =
    message.author?.display_name ||
    message.author?.name ||
    (message.from_kind === "user" ? t("conversationShell.humanActor") : "Agent");
  const time = new Intl.DateTimeFormat(localeTag, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(message.created_at);
  return author + " · " + time;
}

function assignmentState(a: MessageDelegationResult["assignments"][number]) {
  const owner =
    a.assignee_agent_id === a.agent_id
      ? ""
      : (a.assignee_agent_id || a.assignee_user_id
          ? t("conversationShell.reassignedWork")
          : t("conversationShell.unassignedWork")) + " · ";
  if (leadTaskGroup(a) === "waiting") return owner + t("conversationShell.workWaiting");
  const receipt = t(
    a.delivery === "failed"
      ? "conversationShell.dispatchUndelivered"
      : a.delivery === "consumed"
        ? "conversationShell.dispatchConsumed"
        : "conversationShell.dispatchQueued",
  );
  return owner + taskStatusLabel(a.status) + " · " + receipt;
}

type DelegationDialogProps = {
  channel: string;
  project: string;
  messages: MessageDto[];
  initial: MessageDto;
  canManage?: boolean;
  keepCollaborationOpen?: boolean;
  membersState: "ready" | "loading" | "error";
  retryMembers: () => void;
  agents: AgentDto[];
  avatars: ReadonlyMap<string, string | null>;
  close: () => void;
  openTask: (id: string) => void;
  openThread?: (message: MessageDto, jumpToMessageId?: string) => void;
};

export function DelegationDialog(props: DelegationDialogProps) {
  const [manual, setManual] = useState(false);
  const leadId = readLeadAgentId(props.initial);
  return leadId && !manual ? (
    <LeadCollaborationPanel
      source={props.initial}
      leadId={leadId}
      canManage={props.canManage ?? true}
      keepOpenOnNavigate={props.keepCollaborationOpen}
      project={props.project}
      agents={props.agents}
      avatars={props.avatars}
      close={props.close}
      openTask={props.openTask}
      openThread={props.openThread}
      openManual={() => setManual(true)}
    />
  ) : (
    <ManualDelegationDialog {...props} />
  );
}

function ManualDelegationDialog({
  channel,
  project,
  messages,
  initial,
  membersState,
  retryMembers,
  agents,
  avatars,
  close,
  openTask,
  openThread,
}: DelegationDialogProps) {
  const qc = useQueryClient();
  const [source, setSource] = useState(initial.id);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const draft = drafts[source] ?? {};
  const setDraft = (next: Record<string, string>) =>
    setDrafts((all) => ({ ...all, [source]: next }));
  const offered = new Map(
    [initial, ...messages]
      .filter((m) => m.conversation_id === channel && m.from_kind !== "system")
      .map((m) => [m.id, m]),
  );
  const current = offered.get(source);
  const key = leadCollaborationKey(channel, source);
  const prior = useLeadCollaboration(channel, source);
  useLeadCollaborationEvents(channel, source);
  const [showTree, setShowTree] = useState(false);
  const [edges, setEdges] = useState<Record<string, Record<string, string[]>>>({});
  const dependencies = prior.data?.supports_handoffs ? (edges[source] ?? {}) : {};
  const setDependencies = (next: Record<string, string[]>) =>
    setEdges((old) => ({ ...old, [source]: next }));
  const flexible = !!prior.data?.supports_steps;
  const [plans, setPlans] = useState<Record<string, Step[]>>({});
  const steps = plans[source] ?? [];
  const change = (rows: Step[]) => setPlans((old) => ({ ...old, [source]: rows }));
  const assigned = new Map(prior.data?.assignments.map((a) => [a.agent_id, a]));
  const eligible = new Set(
    agents.filter((agent) => flexible || !assigned.has(agent.id)).map((agent) => agent.id),
  );
  const raw = draftLines(draft, eligible);
  const lines = flexible
    ? steps.map((s) => ({ ...s, title: s.title.trim() }))
    : raw.map((line) => {
        const ids = dependencies[line.agent_id]?.filter((id) =>
          raw.some((candidate) => candidate.agent_id === id),
        );
        return ids?.length ? { ...line, depends_on: ids } : line;
      });
  const missing = lines.filter((line) => !line.title).length;
  const committable =
    !!current && prior.isSuccess && membersState === "ready" && canDispatch(lines, eligible);
  const send = useMutation({
    mutationFn: async () => {
      if (!committable) throw Error("invalid");
      return MessageDelegationResultSchema.parse(
        await api(apiPaths.messageDelegations(channel, source), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assignments: lines }),
        }),
      );
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: key, exact: true });
      void qc.invalidateQueries({ queryKey: ["tasks", "board"] });
      void qc.invalidateQueries({ queryKey: ["workspaces", project, "team-activity"] });
    },
  });
  const snapshot =
    prior.data?.assignments.length &&
    (!send.data ||
      send.data.assignments.every((row) =>
        prior.data?.assignments.some((a) => a.task_id === row.task_id),
      ))
      ? prior.data
      : send.data;
  const issue = send.error instanceof ApiError ? send.error : null;
  const detail =
    issue?.status === 409 && issue.body.includes("assignee_cannot_claim")
      ? "dispatchCannotClaim"
      : issue?.status === 409 && issue.body.includes("delegation_conflict")
        ? "dispatchConflict"
        : issue?.status === 403 || issue?.status === 404 || issue?.status === 409
          ? "dispatchNotAvailable"
          : "dispatchFailed";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !send.isPending) close();
      }}
    >
      <DialogContent className="cw-delegation" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {t(
              send.data ? "conversationShell.dispatched" : "conversationShell.dispatchFromMessage",
            )}
          </DialogTitle>
        </DialogHeader>
        {snapshot && (showTree || send.data) ? (
          <>
            <LeadCollaborationGraph
              key={source}
              snapshot={snapshot}
              lead={agents.find((agent) => agent.id === readLeadAgentId(current ?? initial))}
              members={new Map(agents.map((a) => [a.id, a]))}
              avatars={avatars}
              openTask={(id) => {
                close();
                openTask(id);
              }}
              openThread={
                current && openThread
                  ? (jump) => {
                      close();
                      openThread(current, jump);
                    }
                  : undefined
              }
            />
            <footer>
              {!send.data && (
                <Button type="button" variant="outline" onClick={() => setShowTree(false)}>
                  {t("conversationShell.dispatchFromMessage")}
                </Button>
              )}
              <Button variant="outline" onClick={close}>
                {t("common.close")}
              </Button>
            </footer>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (committable && !send.isPending) send.mutate();
            }}
          >
            <section className="cw-source">
              <header>
                <span>{t("conversationShell.dispatchSource")}</span>
                {offered.size > 1 && (
                  <label className="cw-source-picker">
                    <span aria-hidden>{t("conversationShell.changeSource")}</span>
                    <ChevronDownIcon aria-hidden />
                    <select
                      value={source}
                      disabled={send.isPending}
                      aria-label={t("conversationShell.dispatchSource")}
                      onChange={(e) => {
                        setSource(e.target.value);
                        send.reset();
                      }}
                    >
                      {[...offered.values()].map((m) => (
                        <option key={m.id} value={m.id}>
                          {sourceByline(m)} ·{" "}
                          {m.content.trim().slice(0, 44) || t("conversationShell.attachments")}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </header>
              <blockquote>
                {current && <cite dir="auto">{sourceByline(current)}</cite>}
                <span dir="auto">{current?.content || t("conversationShell.attachments")}</span>
              </blockquote>
            </section>
            {current &&
              !readLeadAgentId(current) &&
              prior.isSuccess &&
              membersState === "ready" &&
              agents.length > 0 && (
                <fieldset disabled={send.isPending} className="cw-lead-field">
                  <LeadProposalControl
                    key={current.id}
                    source={current}
                    agents={agents}
                    eligible={eligible}
                    apply={(rows) => {
                      if (flexible) change(asSteps(rows));
                      setDependencies({});
                      setDraft(Object.fromEntries(rows.map((r) => [r.agent_id, r.title])));
                      send.reset();
                    }}
                  />
                </fieldset>
              )}
            <fieldset disabled={send.isPending}>
              <legend>{t("conversationShell.dispatchRecipients")}</legend>
              {prior.isPending && <p role="status">{t("common.loading")}</p>}
              {prior.isError && (
                <p role="alert">
                  {t("conversationShell.dispatchReadFailed")}{" "}
                  <button type="button" onClick={() => void prior.refetch()}>
                    {t("common.retry")}
                  </button>
                </p>
              )}
              {(prior.data?.assignments ?? [])
                .filter((r) => flexible || !agents.some((a) => a.id === r.agent_id))
                .map((r) => (
                  <div key={r.task_id} className="cw-recipient cw-existing">
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        openTask(r.task_id);
                      }}
                    >
                      <span dir="auto">
                        #{r.task_number} {r.title}
                      </span>
                      <small>{assignmentState(r)}</small>
                    </button>
                  </div>
                ))}
              {membersState === "loading" && <p role="status">{t("common.loading")}</p>}
              {membersState === "error" && (
                <p role="alert">
                  {t("teamWork.readFailure")}{" "}
                  <button type="button" onClick={retryMembers}>
                    {t("common.retry")}
                  </button>
                </p>
              )}
              {membersState === "ready" && agents.length === 0 && (
                <p>{t("conversationShell.noDelegates")}</p>
              )}
              {flexible && agents.length > 0 ? (
                <StepEditor steps={steps} agents={agents} onChange={change} />
              ) : (
                agents.map((a) => {
                  const added = Object.hasOwn(draft, a.id);
                  const name = a.display_name || a.name;
                  const was = assigned.get(a.id);
                  if (was)
                    return (
                      <div className="cw-recipient cw-existing" key={a.id}>
                        <button
                          type="button"
                          onClick={() => {
                            close();
                            openTask(was.task_id);
                          }}
                        >
                          <CheckIcon aria-hidden />
                          <span dir="auto">
                            <b>{name}</b> · #{was.task_number} {was.title}
                          </span>
                          <small>{assignmentState(was)}</small>
                        </button>
                      </div>
                    );
                  return (
                    <div className="cw-recipient" key={a.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={added}
                          disabled={
                            !prior.isSuccess ||
                            membersState !== "ready" ||
                            (!added && lines.length >= MAX_DELEGATES)
                          }
                          onChange={(e) => {
                            const next = { ...draft };
                            if (e.target.checked) next[a.id] = "";
                            else {
                              delete next[a.id];
                              setDependencies(
                                Object.fromEntries(
                                  Object.entries(dependencies)
                                    .filter(([id]) => id !== a.id)
                                    .map(([id, ids]) => [id, ids.filter((v) => v !== a.id)]),
                                ),
                              );
                            }
                            setDraft(next);
                            send.reset();
                          }}
                        />
                        <AgentAvatar
                          runtime={a.runtime}
                          size={AVATAR_PX.lg}
                          avatarObjectUrl={avatars.get(a.id)}
                          alt=""
                        />
                        <b dir="auto">{name}</b>
                        <small>{a.runtime}</small>
                      </label>
                      <input
                        type="text"
                        value={draft[a.id] ?? ""}
                        disabled={
                          !prior.isSuccess ||
                          membersState !== "ready" ||
                          (!added && lines.length >= MAX_DELEGATES)
                        }
                        required={added}
                        maxLength={200}
                        aria-label={t("conversationShell.taskFor", { name })}
                        placeholder={t("tasks.taskTitle")}
                        onChange={(e) => {
                          setDraft({ ...draft, [a.id]: e.target.value });
                          send.reset();
                        }}
                      />
                      {prior.data?.supports_handoffs && added && lines.length > 1 && (
                        <details className="cw-prerequisites">
                          <summary>
                            {t("conversationShell.workSelect")} ·{" "}
                            {lines.find((l) => l.agent_id === a.id)?.depends_on?.length ?? 0}
                          </summary>
                          {lines
                            .filter((other) => other.agent_id !== a.id)
                            .map((other) => {
                              const member = agents.find((agent) => agent.id === other.agent_id);
                              const ids = dependencies[a.id] ?? [];
                              return (
                                <label key={other.agent_id}>
                                  <input
                                    type="checkbox"
                                    checked={ids.includes(other.agent_id)}
                                    onChange={(e) => {
                                      setDependencies({
                                        ...dependencies,
                                        [a.id]: e.target.checked
                                          ? [...ids, other.agent_id]
                                          : ids.filter((id) => id !== other.agent_id),
                                      });
                                      send.reset();
                                    }}
                                  />
                                  {member?.display_name || member?.name} {other.title}
                                </label>
                              );
                            })}
                        </details>
                      )}
                    </div>
                  );
                })
              )}
            </fieldset>
            {!flexible && !validDependencies(lines) && (
              <p className="cw-error" role="alert">
                {t("conversationShell.workCycle")}
              </p>
            )}
            {send.isError && (
              <p className="cw-error" role="alert">
                {t(`conversationShell.${detail}`)}
              </p>
            )}
            <footer>
              {!!snapshot && (
                <Button variant="outline" type="button" onClick={() => setShowTree(true)}>
                  {t("conversationShell.leadGraphView")}
                </Button>
              )}
              {eligible.size > 0 && !send.isPending && missing > 0 && (
                <small className="cw-guidance" role="status">
                  {t("conversationShell.missingTitles", { n: missing })}
                </small>
              )}
              <Button variant="outline" type="button" disabled={send.isPending} onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" type="submit" disabled={send.isPending || !committable}>
                {send.isPending
                  ? t("conversationShell.sendingAssignments")
                  : t("conversationShell.dispatchCount", { n: lines.length })}
              </Button>
            </footer>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
