import "./lead-collaboration-graph.css";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { AgentDto, MessageDelegationResult } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { taskStatusLabel } from "@/features/tasks/components/task-status-badge";
import { ArrowUpRightIcon, CheckIcon, TaskIcon, ThreadIcon, UserIcon } from "@/icons";
import { copy } from "@/features/workspaces/delivery-model";
import { t } from "@/lib/i18n";
import {
  leadGraphSignals,
  workTreeLevels,
  leadPhaseLabels,
  leadTaskGroup,
  leadFocus,
  changedInputs,
  ownsOriginalDelivery,
  type LeadGraphSignal,
} from "./lead-collaboration-state";
import { MagicMark, MagicMoment } from "./magic-moment";

type Assignment = MessageDelegationResult["assignments"][number];

type Route = {
  kind: "input" | "pending" | "dispatch";
  taskId?: string;
  path: string;
  upstream?: string;
};

type Props = {
  snapshot: MessageDelegationResult;
  lead: AgentDto | undefined;
  requester?: string | null;
  members: ReadonlyMap<string, AgentDto>;
  avatars: ReadonlyMap<string, string | null>;
  openTask: (id: string) => void;
  openThread?: (jumpToMessageId?: string) => void;
};

type Point = { x: number; y: number };
function railLink(points: Point[]): string {
  const commands = points.map(({ x, y }, index) => {
    if (index === 0) return `M ${x} ${y}`;
    if (index === points.length - 1) return `L ${x} ${y}`;
    const before = points[index - 1]!;
    const after = points[index + 1]!;
    // The rail is orthogonal. Shorten both segments to round the elbow.
    const distance = (point: Point) => Math.abs(point.x - x) + Math.abs(point.y - y);
    const bend = Math.min(6, distance(before) / 2, distance(after) / 2);
    const toward = (point: Point) =>
      `${x + Math.sign(point.x - x) * bend} ${y + Math.sign(point.y - y) * bend}`;
    return `L ${toward(before)} Q ${x} ${y} ${toward(after)}`;
  });
  return commands.join(" ");
}

function beginFlight(animation: SVGAnimationElement | null) {
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) animation?.beginElement();
}

export function leadAssignmentStatus(row: Assignment): string {
  const group = leadTaskGroup(row);
  if (group === "waiting") return t("conversationShell.workWaiting");
  if (group === "attention") return t("conversationShell.dispatchUndelivered");
  if (group === "queued") {
    if (!ownsOriginalDelivery(row)) return taskStatusLabel(row.status);
    return t(
      row.delivery === "consumed"
        ? "conversationShell.dispatchConsumed"
        : "conversationShell.leadTaskQueued",
    );
  }
  return taskStatusLabel(row.status);
}

export function LeadCollaborationGraph({
  snapshot,
  lead,
  requester,
  members,
  avatars,
  openTask,
  openThread,
}: Props) {
  const [selectedId, select] = useState<string | null>(null);
  const graph = useRef<HTMLDivElement>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [hoveredTask, setHoveredTask] = useState<string | null>(null);
  const [focusedTask, setFocusedTask] = useState<string | null>(null);
  const [motion, setMotion] = useState<{
    previous: MessageDelegationResult;
    signals: LeadGraphSignal[];
    version: number;
  }>({ previous: snapshot, signals: [], version: 0 });
  if (motion.previous !== snapshot) {
    const signals = leadGraphSignals(motion.previous, snapshot);
    setMotion(
      signals.length
        ? { previous: snapshot, signals, version: motion.version + 1 }
        : { ...motion, previous: snapshot },
    );
  }

  const rows = snapshot.assignments;
  const levels = workTreeLevels(rows);
  const tasks = new Map(rows.map((row) => [row.task_id, row]));
  const selected = tasks.get(selectedId ?? "") ?? leadFocus(rows) ?? levels.at(-1)?.[0];
  const owner = (row: Assignment) => {
    const agent = row.assignee_agent_id ? members.get(row.assignee_agent_id) : undefined;
    return (
      agent?.display_name ||
      agent?.name ||
      row.owner_name ||
      (row.assignee_user_id
        ? t("conversationShell.humanActor")
        : row.assignee_agent_id
          ? "Agent"
          : t("conversationShell.unassignedWork"))
    );
  };
  const assigned = (row: Assignment) => {
    if (!row.assignee_user_id && !row.assignee_agent_id)
      return t("conversationShell.unassignedWork");
    const name =
      row.assigner_name ||
      (snapshot.lead
        ? lead?.display_name || lead?.name || "Lead"
        : t("conversationShell.humanActor"));
    return row.assigner_id && row.assigner_id === (row.assignee_agent_id || row.assignee_user_id)
      ? t("conversationShell.workSelf")
      : t("conversationShell.workAssigned", { name });
  };
  const recipients = selected
    ? rows.filter((row) => row.inputs?.some((input) => input.task_id === selected.task_id))
    : [];
  const sender = requester || rows[0]?.requester_name || t("conversationShell.humanActor");
  const gradient = useId();

  useLayoutEffect(() => {
    const surface = graph.current;
    if (!surface) return;
    const nodes = Array.from(surface.querySelectorAll<HTMLElement>("[data-graph-route]"));
    function position() {
      if (!surface) return;
      const bounds = surface.getBoundingClientRect();
      if (!bounds.width) return;
      const boxes = new Map(
        nodes.map((node) => [node.dataset.graphRoute, node.getBoundingClientRect()]),
      );
      const next: Route[] = [];
      for (const row of rows) {
        const target = boxes.get("task-" + row.task_id);
        if (!target) continue;
        const inputs = row.inputs?.length ? row.inputs : [null];
        inputs.forEach((input, index) => {
          const from = boxes.get(input ? "task-" + input.task_id : "lead");
          if (!from) return;
          const x = from.left + from.width / 2 - bounds.left;
          const y = from.bottom - bounds.top;
          const endX =
            target.left + (target.width * (index + 1)) / (inputs.length + 1) - bounds.left;
          const endY = target.top - bounds.top;
          // Bypass intervening rows on the outside rail. On a wide join
          // keep separate arrowheads, even when both paths feed one card.
          // Stacked parallel tasks share a centerline. Route incoming
          // dispatches and outgoing results on opposite sides of the stack.
          const center = bounds.width / 2;
          const left = Math.abs(x - center) < 1 ? !!input && endX <= center : x < center;
          const via = left ? 9 : bounds.width - 9;
          const middle = (y + endY) / 2;
          const path =
            endY - y > 72
              ? railLink([
                  { x, y },
                  { x, y: y + 9 },
                  { x: via, y: y + 9 },
                  { x: via, y: endY - 10 },
                  { x: endX, y: endY - 10 },
                  { x: endX, y: endY - 2 },
                ])
              : railLink([
                  { x, y },
                  { x, y: middle },
                  { x: endX, y: middle },
                  { x: endX, y: endY - 2 },
                ]);
          next.push({
            kind: !input ? "dispatch" : input.report_message_id ? "input" : "pending",
            taskId: row.task_id,
            upstream: input?.task_id,
            path,
          });
        });
      }
      setRoutes(next);
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(surface);
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, [rows]);

  const reports = snapshot.assignments.flatMap((row) =>
    row.report_message_id ? [{ ...row, reportMessageId: row.report_message_id }] : [],
  );
  const completed = snapshot.assignments.filter((row) => row.status === "done").length;
  const total = snapshot.assignments.length;
  // Follow the same branch on first render, pointer preview and keyboard navigation.
  const traced = tasks.get(hoveredTask ?? focusedTask ?? "") ?? selected;
  const highlight = traced?.task_id;
  const upstream = new Set(traced?.inputs?.map((input) => input.task_id));
  const branchEvents = (taskId: string) => ({
    onPointerEnter: () => setHoveredTask(taskId),
    onPointerLeave: () => setHoveredTask(null),
    onFocus: () => {
      setHoveredTask(null);
      setFocusedTask(taskId);
    },
    onBlur: () => setFocusedTask(null),
  });
  const leadOrbits = motion.signals.some(
    (signal) => signal.kind === "charge" || signal.kind === "dispatch",
  );
  const saw = (kind: LeadGraphSignal["kind"], taskId?: string) =>
    motion.signals.some(
      (signal) =>
        signal.kind === kind &&
        ("taskId" in signal ? signal.taskId === taskId : taskId === undefined),
    );

  return (
    <div className="lead-graph-layout">
      <div
        ref={graph}
        className="lead-graph"
        data-phase={snapshot.lead?.status}
        data-highlight={highlight ? "task" : undefined}
      >
        <svg className="lead-graph-routes" aria-hidden="true" focusable="false">
          <defs>
            {(["dispatch", "input", "pending"] as const).map((kind) => (
              <marker
                key={kind}
                id={gradient + kind}
                markerWidth="7"
                markerHeight="7"
                refX="6"
                refY="3.5"
                orient="auto"
              >
                <path
                  d="M 1 1 L 6 3.5 L 1 6"
                  stroke={
                    kind === "input"
                      ? "var(--tree-ready)"
                      : kind === "pending"
                        ? "var(--lead-attention)"
                        : "var(--graph-route)"
                  }
                  fill="none"
                />
              </marker>
            ))}
            <linearGradient id={gradient}>
              <stop offset="0" stopColor="#8fb3ea" stopOpacity="0" />
              <stop offset=".56" stopColor="#8fb3ea" stopOpacity=".7" />
              <stop offset="1" stopColor="#d89a4c" />
            </linearGradient>
          </defs>
          {routes.map((route) => {
            const row = route.taskId ? tasks.get(route.taskId) : undefined;
            const flying =
              route.kind === "dispatch"
                ? saw("dispatch", route.taskId)
                : route.kind === "input" &&
                  (saw("report", route.upstream) || saw("done", route.upstream));
            return (
              <g key={route.kind + (route.taskId ?? "") + (route.upstream ?? "")}>
                <path
                  className="lead-graph-route"
                  data-kind={route.kind}
                  markerEnd={`url(#${gradient + route.kind})`}
                  data-delivery={row?.delivery}
                  data-running={
                    (route.kind === "dispatch" && row && leadTaskGroup(row) === "active") ||
                    undefined
                  }
                  data-highlighted={
                    highlight === route.taskId ||
                    (highlight && highlight === route.upstream) ||
                    undefined
                  }
                  d={route.path}
                />
                {flying && (
                  <g className="lead-graph-comet" key={motion.version}>
                    <animateMotion
                      ref={beginFlight}
                      begin="indefinite"
                      path={route.path}
                      dur="650ms"
                      rotate="auto"
                      fill="freeze"
                    />
                    <path d="M -21 0 L 0 0" stroke={`url(#${gradient})`} strokeWidth="2.5" />
                    <path d="M -4 0 L -1.3 -1.3 L 0 -5 L 1.3 -1.3 L 5 0 L 1.3 1.3 L 0 5 L -1.3 1.3 Z" />
                    <circle cx="-9" cy="3.5" r="1" fill="#81a4e0" />
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        <div className="lead-graph-card lead-graph-lead" data-graph-route="lead">
          <div className="tree-origin">
            <button
              type="button"
              className="tree-request"
              disabled={!openThread}
              onClick={() => openThread?.()}
              title={t("conversationShell.leadOpenSourceThread")}
            >
              <ThreadIcon aria-hidden="true" />
              <span>
                <strong dir="auto">{sender}</strong>
                <small>
                  {t("conversationShell.workStarted")}
                  {openThread && " ↗"}
                </small>
              </span>
            </button>
            {(snapshot.lead || lead) && (
              <>
                <span className="tree-designate">
                  {t("conversationShell.workAppointed")}
                  <span aria-hidden="true">→</span>
                </span>
                <span className="lead-graph-owner">
                  <span className="lead-graph-portrait">
                    <Portrait agent={lead} avatars={avatars} size={AVATAR_PX.lg} />
                    {leadOrbits && (
                      <span key={motion.version} className="lead-graph-orbit" aria-hidden="true" />
                    )}
                  </span>
                  <span>
                    <strong dir="auto">
                      {lead?.display_name || lead?.name || "Lead"} <em>Lead</em>
                    </strong>
                    <span className="lead-graph-stage" data-state={snapshot.lead?.status}>
                      <MagicMark />
                      {t(
                        snapshot.lead
                          ? leadPhaseLabels[snapshot.lead.status]
                          : "conversationShell.leadWaitingForProgress",
                      )}
                    </span>
                  </span>
                </span>
              </>
            )}
          </div>
          {total > 0 && (
            <div className="lead-graph-progress">
              <progress
                max={total}
                value={completed}
                aria-label={t("conversationShell.leadCompletedTasks", { n: completed, total })}
              />
              <small aria-hidden="true">
                {t("conversationShell.leadCompletedTasks", { n: completed, total })}
              </small>
            </div>
          )}
        </div>
        {!rows.length && (
          <div className="lead-graph-empty">
            <TaskIcon aria-hidden="true" />
            {t("conversationShell.leadGraphNoTasks")}
          </div>
        )}
        {levels.map((level, idx) => (
          <div
            className="lead-graph-branches"
            key={idx}
            data-single={level.length === 1 || undefined}
            data-many={level.length > 2 || undefined}
          >
            {idx === 0 && level.length > 1 && (
              <span className="tree-parallel">{t("conversationShell.workParallel")}</span>
            )}
            {level.map((row) => {
              const agent = row.assignee_agent_id ? members.get(row.assignee_agent_id) : undefined;
              const inputs = row.inputs ?? [];
              const missing = inputs.filter((input) => !input.report_message_id);
              const blocked = missing.some(
                (input) => tasks.get(input.task_id)?.status === "closed",
              );
              const pending = missing.length === 1 ? tasks.get(missing[0]!.task_id) : undefined;
              const status =
                leadTaskGroup(row) === "waiting"
                  ? blocked
                    ? t("conversationShell.workBlocked")
                    : pending
                      ? t("conversationShell.workWaitFor", { name: owner(pending) })
                      : leadAssignmentStatus(row)
                  : row.status === "done" && row.report_message_id
                    ? t("conversationShell.workReported")
                    : leadAssignmentStatus(row);
              const effect = saw("done", row.task_id)
                ? "done"
                : saw("working", row.task_id)
                  ? "working"
                  : saw("receipt", row.task_id)
                    ? "receipt"
                    : undefined;
              return (
                <button
                  type="button"
                  key={row.task_id}
                  className="lead-graph-card lead-graph-task"
                  data-graph-route={"task-" + row.task_id}
                  data-graph-task={row.task_id}
                  data-graph-original={ownsOriginalDelivery(row) ? "true" : undefined}
                  data-graph-reported={row.report_message_id ? "true" : undefined}
                  data-group={leadTaskGroup(row)}
                  data-related={
                    upstream.has(row.task_id)
                      ? "input"
                      : inputs.some((input) => input.task_id === highlight)
                        ? "output"
                        : undefined
                  }
                  data-highlighted={highlight === row.task_id || undefined}
                  {...branchEvents(row.task_id)}
                  aria-pressed={selected?.task_id === row.task_id}
                  onClick={() => select(row.task_id)}
                >
                  <span className="lead-graph-task-meta">
                    <span className="lead-graph-owner">
                      <Portrait agent={agent} avatars={avatars} />
                      <span className="lead-graph-person" dir="auto">
                        {owner(row)}
                      </span>
                    </span>
                    <span className="lead-graph-task-state">{status}</span>
                  </span>
                  <strong className="lead-graph-task-title" title={row.title} dir="auto">
                    <small>#{row.task_number}</small> {row.title}
                  </strong>
                  <small>
                    {assigned(row)}
                    {inputs.length > 0 && (
                      <>
                        {" "}
                        ·{" "}
                        {t("conversationShell.workReceived", {
                          n: inputs.length - missing.length,
                          total: inputs.length,
                        })}
                      </>
                    )}
                  </small>
                  {inputs.length > 0 && (
                    <span className="tree-input-tags">
                      {inputs.map((input) => (
                        <small key={input.task_id} data-ready={!!input.report_message_id}>
                          #{tasks.get(input.task_id)?.task_number}{" "}
                          {t(
                            input.report_message_id
                              ? input.released_at != null
                                ? "conversationShell.workSaved"
                                : "conversationShell.workReady"
                              : "conversationShell.workMissing",
                          )}
                        </small>
                      ))}
                    </span>
                  )}
                  {effect && (
                    <span
                      key={motion.version}
                      className="lead-graph-node-effect"
                      data-effect={effect}
                      aria-hidden="true"
                    >
                      {effect === "done" && <MagicMoment kind="finish" />}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {selected && (
        <div className="tree-inspector" aria-live="polite">
          <button className="tree-title" type="button" onClick={() => openTask(selected.task_id)}>
            <strong dir="auto">
              #{selected.task_number} · {selected.title}
            </strong>
            <span>
              {t("conversationShell.workTask")} <ArrowUpRightIcon aria-hidden="true" />
            </span>
          </button>
          <dl>
            <dt>{t("conversationShell.workOwner")}</dt>
            <dd>
              {owner(selected)}

              {selected.agent_id !== selected.assignee_agent_id && (
                <>
                  {" "}
                  · {t("conversationShell.workBefore")}{" "}
                  {members.get(selected.agent_id)?.display_name ||
                    members.get(selected.agent_id)?.name ||
                    "Agent"}
                </>
              )}
            </dd>
            <dt>{copy("指派人", "Assigned by")}</dt>
            <dd>{selected.assigner_name || copy("未记录", "Not recorded")}</dd>
            {selected.independent_review && (
              <>
                <dt>{copy("复核方式", "Review")}</dt>
                <dd>{copy("独立复核上游结果", "Independent review of inputs")}</dd>
              </>
            )}
            {changedInputs(selected, rows).length > 0 && (
              <>
                <dt>{copy("需要重新确认", "Recheck")}</dt>
                <dd role="status">
                  {copy(
                    "已引用的上游报告发生变化，请先核对已有结果",
                    "An input report changed. Check the existing result first.",
                  )}
                </dd>
              </>
            )}
            <dt>{t("conversationShell.workInput")}</dt>
            <dd>
              {selected.inputs?.length
                ? selected.inputs.map((input) => {
                    const task = tasks.get(input.task_id);
                    if (!task) return null;
                    const label = input.report_message_id
                      ? t(
                          input.released_at != null
                            ? "conversationShell.workSaved"
                            : "conversationShell.workReady",
                        )
                      : leadAssignmentStatus(task);
                    return (
                      <button
                        key={task.task_id}
                        data-ready={!!input.report_message_id}
                        type="button"
                        onClick={() =>
                          input.report_message_id && openThread
                            ? openThread(input.report_message_id)
                            : select(task.task_id)
                        }
                      >
                        #{task.task_number} {owner(task)} · {label}
                        {input.report_message_id && openThread && " ↗"}
                      </button>
                    );
                  })
                : t("conversationShell.workDirect")}
            </dd>
            <dt>{t("conversationShell.workOutput")}</dt>
            <dd>
              {recipients.length ? (
                recipients.map((task) => (
                  <button key={task.task_id} type="button" onClick={() => select(task.task_id)}>
                    #{task.task_number} {owner(task)} · {task.title}
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  disabled={!openThread}
                  onClick={() => openThread?.(selected.report_message_id ?? undefined)}
                >
                  {sender} · {t("conversationShell.leadOpenSourceThread")} ↗
                </button>
              )}
            </dd>
          </dl>
        </div>
      )}
      <div
        className="lead-graph-card lead-graph-return"
        data-graph-route="return"
        data-reported={reports.length > 0 || undefined}
      >
        <span className="lead-graph-return-icon">
          {reports.length > 0 ? (
            <CheckIcon aria-hidden="true" />
          ) : (
            <ThreadIcon aria-hidden="true" />
          )}
        </span>
        <span className="lead-graph-return-info">
          <strong>{t("conversationShell.leadGraphReturn")}</strong>
          <small>
            {reports.length
              ? t("conversationShell.leadGraphReportCount", { n: reports.length })
              : t("conversationShell.leadGraphNoReports")}
          </small>
        </span>
        {openThread && reports.length > 0 && (
          <div className="lead-graph-reports">
            {reports.map((row) => (
              <button
                key={row.task_id}
                type="button"
                title={row.title}
                aria-label={t("conversationShell.leadGraphOpenReport", { n: row.task_number })}
                data-highlighted={highlight === row.task_id || undefined}
                {...branchEvents(row.task_id)}
                onClick={() => openThread(row.reportMessageId)}
              >
                #{row.task_number}
                <ArrowUpRightIcon aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        {motion.signals.some((signal) => signal.kind === "report") && (
          <span
            key={motion.version}
            className="lead-graph-node-effect"
            data-effect="report"
            aria-hidden="true"
          >
            <MagicMoment kind="finish" />
          </span>
        )}
      </div>
    </div>
  );
}

function Portrait({
  agent,
  avatars,
  size = AVATAR_PX.sm,
}: {
  agent: AgentDto | undefined;
  avatars: Props["avatars"];
  size?: typeof AVATAR_PX.sm | typeof AVATAR_PX.lg;
}) {
  return agent ? (
    <AgentAvatar
      runtime={agent.runtime}
      avatarObjectUrl={avatars.get(agent.id)}
      size={size}
      alt=""
    />
  ) : (
    <span className="lead-graph-icon">
      <UserIcon aria-hidden="true" />
    </span>
  );
}
