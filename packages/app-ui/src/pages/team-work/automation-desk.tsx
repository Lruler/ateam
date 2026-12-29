import {
  ScheduleItem,
  scheduleProblem,
  ScheduleFilters,
  type CardFilter,
} from "@/features/agents/components/agent-schedules-card";
import { useBotIndex } from "@/features/agents/automation/use-bot-index";

import { copy } from "@/features/workspaces/delivery-model";
import { scopedStudioUrl, studioTaskUrl } from "@/navigation/project-studio";
import { LeadCollaborationGraph } from "@/features/tasks/message-delegation/lead-collaboration-graph";
import {
  useLeadCollaboration,
  useLeadCollaborationEvents,
} from "@/features/tasks/message-delegation/use-lead-collaboration";
import { Button } from "@/components/ui/button";
import type { Assignment } from "@/features/agents/automation/bot-model";
import "./global-automation.css";
import { useRef, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { AgentDto } from "@ateam/shared";
import { useCancelAgentSchedule, agentScheduleOptions } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { getCurrentUserId } from "@/features/session/current-user";
import { playMagicMoment } from "@/features/tasks/message-delegation/magic-moment";
import { useChannelsForWorkspace } from "@/features/workspaces/hooks";
import { joinedProjectChats } from "@/features/workspaces/project-studio-model";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  ClockIcon,
  GroupChatIcon,
  PlayIcon,
  PlusIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { useNav } from "@/router";
import {
  contextForTask,
  ruleState,
  triggers,
  type Rule,
  outcomes,
} from "@/features/agents/automation/automation-model";
import { toast } from "@/lib/toast";
import {
  agentName,
  ruleTime,
  useRuleWrite,
  type Team,
} from "@/features/agents/automation/automation-service";
import { Portrait } from "./flow-parts";
import { useTaskDetail } from "@/features/tasks/hooks/hooks";
import { useTaskHistory } from "@/features/tasks/hooks/use-task-history";
import { reviewEvidence } from "@/features/tasks/model/review-evidence";
import { AutomationEditor } from "./automation-editor";
import { Plan } from "./bot-desk";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import "./automation.css";

type Context = {
  jump: (target: MessageJumpTarget) => boolean;
  projects: readonly { id: string; name: string }[];
  project: string;
  params: URLSearchParams;
  agents: AgentDto[];
};
function AutomationRow({ rule, owner, team }: { rule: Rule; owner: AgentDto; team: Team }) {
  const write = useRuleWrite(team.viewer);
  const cancel = useCancelAgentSchedule(owner.id);
  const busy = write.isPending || cancel.isPending;
  const state = ruleState(rule);
  const source = team.agents.find((a) => a.id === rule.source);
  const room = team.rooms.find((r) => r.id === rule.conversation);
  const frequency = triggers.find(([v]) => v === rule.cadence);
  const action = rule.paused
    ? "teamWork.ruleResume"
    : rule.cadence
      ? "teamWork.ruleStop"
      : "teamWork.rulePause";
  const status = rule.outcome && outcomes[rule.outcome];
  const row = useRef<HTMLElement>(null);
  const running = rule.outcome === "firing";
  const live = state === "active";
  const failed = !!rule.problem || rule.outcome === "failed";
  const showAction =
    state !== "ended" && (!rule.cadence || (!!rule.schedule_id && rule.outcome === "pending"));
  function toggle() {
    if (busy) return;
    if (!rule.cadence)
      write.mutate(
        { agent: owner.id, command: { action: "pause", id: rule.id, paused: !rule.paused } },
        {
          onSuccess: () => {
            if (row.current && rule.paused) playMagicMoment(row.current, "meteor");
          },
        },
      );
    else if (rule.schedule_id) cancel.mutate(rule.schedule_id);
  }
  return (
    <article className="af-rule" data-state={state} ref={row}>
      <div className="af-avatars" aria-hidden>
        {source ? (
          <Portrait agent={source} tier="lg" avatars={team.avatars} />
        ) : (
          <span>
            <ClockIcon />
          </span>
        )}
        <Portrait agent={owner} tier="lg" avatars={team.avatars} />
      </div>
      <div className="af-rule-main">
        <strong dir="auto">
          {rule.title}
          {rule.task_number && <small>#{rule.task_number}</small>}
        </strong>
        <div className="af-route-copy">
          <b dir="auto">
            {source
              ? agentName(source)
              : rule.cron
                ? calendarText(rule.cron)
                : frequency && t(frequency[1])}
          </b>
          <ArrowRightIcon aria-hidden />
          <b dir="auto">{agentName(owner)}</b>
          <ArrowRightIcon aria-hidden />
          <GroupChatIcon aria-hidden />
          <b dir="auto">
            {rule.workspace ? room?.title || rule.channel : copy("仅我 · 私聊", "Only me · DM")}
          </b>
        </div>
      </div>
      <div className="af-timing">
        <span data-problem={failed}>
          <i />
          {t(
            rule.paused
              ? "teamWork.paused"
              : failed
                ? "agents.failed2"
                : running
                  ? "agents.scheduleFiring"
                  : live
                    ? rule.next_at
                      ? "teamWork.ruleRunning"
                      : "teamWork.waiting"
                    : (status ?? "teamWork.archivedRules"),
          )}
        </span>
        <small>
          {rule.next_at
            ? t("teamWork.atNext", { time: ruleTime(rule.next_at) })
            : t("teamWork.consumed", { count: rule.consumed, n: rule.quota })}
        </small>
      </div>
      <div className="af-toggle-slot">
        {showAction && (
          <button
            className="af-toggle focus-outline"
            type="button"
            disabled={busy}
            onClick={toggle}
            title={t(action)}
            aria-label={t(action) + " · " + rule.title}
          >
            {rule.paused ? (
              <PlayIcon aria-hidden />
            ) : rule.cadence ? (
              <span className="af-stop" aria-hidden />
            ) : (
              <span className="af-pause" aria-hidden />
            )}
            {t(action)}
          </button>
        )}
      </div>
      {(write.isError || cancel.isError) && (
        <p role="alert">{t(write.isError ? "teamWork.ruleRetry" : "agents.cancelFailed")}</p>
      )}
      {rule.problem && (
        <p role="status">
          {t("agents.wakeFailures", { count: Math.max(rule.failures, 1) })} · {rule.problem}
        </p>
      )}
      <details className="af-more">
        <summary aria-label={rule.title + " · " + t("teamWork.lastResult")}>
          <ChevronDownIcon aria-hidden />
        </summary>
        <div>
          <span>{rule.instruction}</span>
          <span>{t("teamWork.consumed", { count: rule.consumed, n: rule.quota })}</span>
          {status && (
            <span>
              {t("teamWork.lastResult")} · {t(status)}
            </span>
          )}
          {rule.last_at && <time>{t("teamWork.lastAt", { time: ruleTime(rule.last_at) })}</time>}
        </div>
      </details>
    </article>
  );
}

function calendarText(cron: string) {
  const [minute, hour, , , day] = cron.split(" ");
  return (
    (day === "1-5" ? copy("工作日", "Weekdays") : copy("每天", "Daily")) +
    " " +
    hour?.padStart(2, "0") +
    ":" +
    minute?.padStart(2, "0")
  );
}
function WorkflowTree({
  team,
  room,
  id,
  project,
  jump,
}: {
  team: Team;
  room: string;
  id: string;
  project: string;
  jump: Context["jump"];
}) {
  const query = useLeadCollaboration(room, id);
  useLeadCollaborationEvents(room, id);
  const nav = useNav();
  return query.isError ? (
    <p role="alert">{t("teamWork.readFailure")}</p>
  ) : query.data ? (
    <LeadCollaborationGraph
      snapshot={query.data}
      lead={undefined}
      members={new Map(team.agents.map((a) => [a.id, a]))}
      avatars={team.avatars}
      requester={copy("自动化", "Automation")}
      openTask={(task) => nav.go(studioTaskUrl(project, task))}
      openThread={(message) =>
        jump({ workspaceId: project, channelId: room, messageId: message ?? id })
      }
    />
  ) : (
    <p>{t("common.loading")}</p>
  );
}

function History({ team, rule, jump }: { team: Team; rule: Rule; jump: Context["jump"] }) {
  const [id, select] = useState("");
  const nav = useNav();
  const runs = rule.history ?? [];
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const checkReceipts = async () => {
    if (checking) return;
    setChecking(true);
    setCheckFailed(false);
    try {
      await client.refetchQueries(
        {
          predicate: (q) =>
            q.queryKey[0] === "agents" &&
            q.queryKey[2] === "bot-index" &&
            q.queryKey[3] === team.viewer,
          type: "active",
        },
        { throwOnError: true, cancelRefetch: false },
      );
    } catch {
      setCheckFailed(true);
    } finally {
      setChecking(false);
    }
  };
  if (!runs.length) return null;
  return (
    <details
      className="auto-history"
      onToggle={(event) => {
        if (!event.currentTarget.open) select("");
      }}
    >
      <summary>
        {copy("执行记录", "Runs")} · {runs.length}
      </summary>
      <div className="auto-line">
        <button type="button" disabled={checking} onClick={() => void checkReceipts()}>
          {checking ? t("common.loading") : copy("核对执行回执", "Refresh receipts")}
        </button>
        {checkFailed && <span role="alert">{t("teamWork.readFailure")}</span>}
      </div>
      {runs.map((r) => (
        <div key={r.message}>
          <div className="auto-line">
            <time>{ruleTime(r.at)}</time>
            <span>
              {r.total
                ? copy(r.done + "/" + r.total + " 步完成", r.done + "/" + r.total + " steps done")
                : copy("消息已生成", "Message created")}
            </span>
            <span data-problem={!!r.failed}>
              {r.failed
                ? copy("接收失败 · " + r.failed, "Receipt failed · " + r.failed)
                : r.pending
                  ? copy("待接收 · " + r.pending, "Pending · " + r.pending)
                  : r.delivered
                    ? copy("已接收 · " + r.delivered, "Received · " + r.delivered)
                    : copy("暂无接收回执", "No receipt yet")}
            </span>
            {r.total > 0 && (
              <button
                type="button"
                aria-expanded={id === r.message}
                onClick={() => select(id === r.message ? "" : r.message)}
              >
                {t("conversationShell.leadGraphView")}
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                rule.workspace
                  ? jump({
                      workspaceId: rule.workspace,
                      channelId: rule.conversation,
                      messageId: r.message,
                    })
                  : nav.toDirect(rule.conversation)
              }
            >
              {copy("查看会话", "Conversation")} ↗
            </button>
          </div>
          {id === r.message && (
            <WorkflowTree
              team={team}
              room={rule.conversation}
              id={r.message}
              project={rule.workspace ?? ""}
              jump={jump}
            />
          )}
        </div>
      ))}
    </details>
  );
}

export function AutomationDesk({ project, projects, params, agents, jump }: Context) {
  const viewer = getCurrentUserId();
  const nav = useNav();
  const index = useBotIndex(agents);

  const avatars = useAgentAvatarObjectUrls(agents);
  const chats = useChannelsForWorkspace(project || null, !!project);
  const rooms = joinedProjectChats(project, chats.data ?? []).filter((r) => r.closed_at === null);
  const owner = params.get("executor") ?? "";
  const example = contextForTask(params);
  const [editing, edit] = useState<boolean | Assignment>(!!example || params.has("compose"));
  const start = (plan: boolean | Assignment) => {
    edit(plan);
    document.querySelector(".team-work:has(.automation-hub)")?.scrollTo({ top: 0 });
  };
  const [tab, setTab] = useState<"all" | "timed" | "event" | "history" | "issues">(
    params.get("run") ? "history" : "all",
  );
  const mine = agents.filter((a) => viewer && a.created_by_user_id === viewer);
  const selected = mine.filter((a) => !owner || a.id === owner);
  const queries = useQueries({ queries: selected.map((a) => agentScheduleOptions(a.id, "all")) });
  const schedules = queries.flatMap((q, i) =>
    q.isError
      ? []
      : (q.data ?? [])
          .filter((row) => !project || rooms.some((r) => r.id === row.target_conversation_id))
          .map((row) => ({ row, agent: selected[i]! })),
  );
  const scoped = ({ owner: id, rule, runs }: Assignment) =>
    (!project || rule.workspace === project) &&
    (!owner ||
      id === owner ||
      rule.reviewer === owner ||
      runs.some((r) => r.worker === owner) ||
      rule.steps?.some((s) => s.agent_id === owner));
  const rules = index.rules.filter(scoped);
  const plans = index.plans.filter(scoped);
  const all = [...rules, ...plans];
  const active =
    all.filter((p) => ruleState(p.rule) === "active").length +
    schedules.filter(({ row }) => row.status === "pending" || row.status === "firing").length;
  const issue = (p: Assignment) =>
    !!p.rule.problem ||
    p.rule.outcome === "failed" ||
    p.rule.failures > 0 ||
    !!p.rule.history?.[0]?.failed;
  const notices = index.signals.filter(
    (s) =>
      s.kind === "notice" &&
      (!owner || s.agent.id === owner) &&
      (!project || s.workspace === project),
  );
  const outstanding = tab === "issues" ? notices : [];
  const issues =
    notices.length +
    all.filter(issue).length +
    schedules.filter(({ row }) => scheduleProblem(row)).length;
  const match = (p: Assignment) =>
    tab === "history"
      ? !!(
          p.runs.length ||
          p.rule.history?.length ||
          p.rule.last_at ||
          ruleState(p.rule) === "ended"
        )
      : tab === "issues"
        ? issue(p)
        : tab === "event"
          ? !p.rule.cadence
          : tab === "timed"
            ? p.rule.cadence > 0
            : true;
  const [scheduleFilter, setScheduleFilter] = useState<CardFilter>("all");
  const filtered = schedules.filter(({ row }) =>
    tab === "history"
      ? !!row.fired_count || !["pending", "firing"].includes(row.status)
      : tab === "issues"
        ? scheduleProblem(row)
        : tab !== "event",
  );
  const visibleSchedules = filtered.filter(
    ({ row }) =>
      scheduleFilter === "all" ||
      (scheduleFilter === "active"
        ? row.status === "pending" || row.status === "firing"
        : scheduleFilter === "issues"
          ? !!scheduleProblem(row)
          : row.status === scheduleFilter),
  );
  const source = typeof editing === "object" ? editing : undefined;
  const change = (scope: string, executor: string) =>
    nav.go(
      scopedStudioUrl("rules", scope) +
        (executor ? "&executor=" + encodeURIComponent(executor) : ""),
    );
  const pending =
    index.loading || queries.some((q) => q.isPending) || (!!project && chats.isPending);
  const failed = index.failed || queries.some((q) => q.isError) || (!!project && chats.isError);
  if (!viewer) return null;
  const team = { agents, rooms, avatars, viewer };
  const empty = !outstanding.length && filtered.length === 0 && !all.some(match);
  const tabs = [
    ["all", copy("全部", "All")],
    ["timed", copy("定时", "Scheduled")],
    ["event", copy("交付触发", "On submission")],
    ["history", copy("执行记录", "History")],
    ["issues", copy("异常", "Issues") + (issues ? " · " + issues : "")],
  ] as const;
  const close = () => {
    edit(false);
    if (example || params.has("compose")) change(project, owner);
  };
  return (
    <div className="af-desk automation-hub" data-editing={!!editing}>
      <header className="auto-hero">
        <div>
          <div className="auto-kicker">
            <i aria-hidden>✦</i> {copy("自动化", "Automations")}
          </div>
          <h1>
            {project
              ? projects.find((p) => p.id === project)?.name
              : owner && selected[0]
                ? agentName(selected[0])
                : copy("全部自动化", "All automations")}
          </h1>
          <p>
            {copy("进行中", "Active")} <b>{active}</b> <span>·</span> {copy("定时", "Scheduled")}{" "}
            <b>{all.filter((p) => !!p.rule.cadence).length + schedules.length}</b> <span>·</span>{" "}
            {copy("交付触发", "On submission")} <b>{all.filter((p) => !p.rule.cadence).length}</b>
          </p>
        </div>
        {!editing && (
          <Button
            className="automation-primary"
            size="sm"
            variant="primary"
            disabled={!mine.length}
            onClick={() => start(true)}
          >
            <PlusIcon />
            {copy("新建自动化", "New automation")}
          </Button>
        )}
      </header>
      {editing ? (
        example === "invalid" ? (
          <div className="auto-blank">
            <p role="alert">{t("teamWork.readFailure")}</p>
            <Button onClick={close}>{t("common.cancel")}</Button>
          </div>
        ) : (
          <DraftEditor
            task={params.get("reuse")}
            revision={params.get("revision")}
            team={team}
            projects={projects}
            project={source?.rule.workspace || project}
            executor={source?.owner || owner}
            example={example}
            initial={source}
            back={close}
            done={(scope, executor) => {
              toast.success(copy("自动化已启用", "Automation enabled"));
              edit(false);
              setTab("all");
              if (
                example ||
                params.has("compose") ||
                (project && project !== scope) ||
                (owner && owner !== executor)
              )
                change(project ? scope : "", owner === executor ? owner : "");
              index.refresh();
            }}
          />
        )
      ) : (
        <>
          <div className="auto-filters">
            <div className="auto-tabs">
              {tabs.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === tab}
                  onClick={() => {
                    setTab(key);
                    setScheduleFilter("all");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="auto-filters">
              <select
                aria-label={copy("项目范围", "Project scope")}
                value={project}
                onChange={(e) => change(e.target.value, "")}
              >
                <option value="">{copy("全部范围", "All scopes")}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={copy("执行成员", "Agent")}
                value={owner}
                onChange={(e) => change(project, e.target.value)}
              >
                <option value="">{copy("全部 Agent", "All agents")}</option>
                {mine.map((a) => (
                  <option key={a.id} value={a.id}>
                    {agentName(a)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {failed && (
            <p role="alert">
              {t("teamWork.readFailure")}{" "}
              <button
                onClick={() => {
                  index.refresh();
                  queries.forEach((q) => void q.refetch());
                  if (project) void chats.refetch();
                }}
              >
                {t("common.retry")}
              </button>
            </p>
          )}
          {owner && !selected.length && <p role="alert">{t("teamWork.ownerUnavailable")}</p>}
          {outstanding.map((n) => (
            <article key={n.object} className="af-rule" data-state="failed">
              <div className="af-rule-main">
                <strong>
                  {copy("退回已记录 · 通知待核对", "Returned · notification unconfirmed")}
                </strong>
                <span>
                  {n.agent.display_name || n.agent.name} · {ruleTime(n.at)}
                </span>
              </div>
              <Button
                variant="outline"
                size="xs"
                onClick={() => nav.go(studioTaskUrl(n.workspace, n.object))}
              >
                {copy("核对回执", "Check receipt")}
              </Button>
            </article>
          ))}
          {empty && pending ? (
            <div className="auto-blank" role="status">
              {t("common.loading")}
            </div>
          ) : (
            empty &&
            !failed && (
              <div className="auto-blank">
                <div aria-hidden>✧</div>
                <strong>
                  {!mine.length
                    ? t("teamWork.noOwner")
                    : tab === "all"
                      ? copy("还没有自动化", "No automations yet")
                      : copy("这里暂无记录", "No matching records")}
                </strong>
                {tab === "all" && !!mine.length && (
                  <p>
                    {project
                      ? copy(
                          "定期检查项目进度，或在提交验收时启动协作。",
                          "Schedule a check or start a workflow on submission.",
                        )
                      : copy(
                          "例如，每个工作日 9 点，让助理私聊你今天的待办。",
                          "Try a private briefing every weekday at 9.",
                        )}
                  </p>
                )}
                {!mine.length && (
                  <Button size="sm" onClick={() => nav.toUtilitySection("members")}>
                    {t("teamWork.addAgent")}
                  </Button>
                )}
              </div>
            )
          )}
          {rules.filter(match).map((plan) => {
            const agent = agents.find((a) => a.id === plan.owner);
            const rule = plan.rule;
            if (!agent) return null;
            return (
              <section className="auto-card" key={rule.id}>
                <AutomationRow rule={rule} owner={agent} team={team} />
                <div className="auto-extra">
                  <span>
                    {rule.steps?.length
                      ? copy(rule.steps.length + " 个步骤", rule.steps.length + " steps")
                      : copy("单人执行", "Single agent")}
                    {rule.timezone ? " · " + rule.timezone : ""}
                  </span>
                  <button type="button" onClick={() => start(plan)}>
                    {copy("以此新建", "Duplicate")}
                  </button>
                </div>
                <History rule={rule} team={team} jump={jump} />
              </section>
            );
          })}
          {plans.filter(match).map((plan) => (
            <Plan
              key={plan.rule.id}
              team={{
                ...team,
                rooms: rooms.length
                  ? rooms
                  : [{ id: plan.rule.conversation, title: plan.rule.channel || "" }],
              }}
              plan={plan}
              project={plan.rule.workspace || project}
              jump={jump}
              reuse={() => start(plan)}
            />
          ))}
          {!!filtered.length && (
            <div className="agent-schedules auto-schedules">
              <ScheduleFilters value={scheduleFilter} onChange={setScheduleFilter} />
              <ul className="schedule-list">
                {!visibleSchedules.length && (
                  <li role="status">
                    {copy("没有符合筛选条件的定时任务", "No matching schedules")}
                  </li>
                )}
                {visibleSchedules.map(({ row, agent }) => (
                  <li key={row.id} className="auto-card">
                    <div className="auto-line">
                      <span>
                        ✦ {agentName(agent)} · {copy("定时任务", "Scheduled task")}
                      </span>
                    </div>
                    <ul>
                      <ScheduleItem row={row} agentId={agent.id} />
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function DraftEditor({
  task,
  revision,
  ...props
}: React.ComponentProps<typeof AutomationEditor> & {
  task: string | null;
  revision: string | null;
}) {
  return task ? (
    <CompletedDraft key={task} task={task} revision={revision} {...props} />
  ) : (
    <AutomationEditor {...props} />
  );
}

// URLs carry only identifiers. Never transfer a report, DM or token via navigation.
function CompletedDraft({
  task,
  revision,
  ...props
}: React.ComponentProps<typeof AutomationEditor> & { task: string; revision: string | null }) {
  const detail = useTaskDetail(task);
  const history = useTaskHistory(task);
  const item = detail.data;
  const head = history.data?.[0];
  const meta = head?.meta;
  if (detail.isPending || history.isPending) return <div role="status">{t("common.loading")}</div>;
  if (
    detail.isError ||
    history.isError ||
    !item ||
    !meta ||
    !("task_status" in meta) ||
    item.status !== "done" ||
    meta.task_status !== "done" ||
    head.id !== revision ||
    item.assignee?.type !== "agent" ||
    item.assignee.id !== props.executor ||
    (item.place.kind === "workspace" ? item.place.workspace_id : "") !== props.project ||
    props.initial ||
    props.example
  )
    return (
      <div role="alert">
        {copy("任务或验收版本已变更，请重新打开任务。", "Task or review changed. Reopen the task.")}
        <Button onClick={props.back}>{t("common.cancel")}</Button>
      </div>
    );
  const steps = "workflow_steps" in meta ? meta.workflow_steps : undefined;
  const checks =
    item.place.kind === "workspace"
      ? reviewEvidence(item.content, undefined, []).map((row) => row.text)
      : [];
  return (
    <AutomationEditor
      {...props}
      reuse={{ channel: item.place.conversation_id, title: item.title, steps, checks }}
    />
  );
}
