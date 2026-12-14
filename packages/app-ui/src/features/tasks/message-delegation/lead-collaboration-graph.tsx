import "./lead-collaboration-graph.css";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { AgentDto, MessageDelegationResult } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { taskStatusLabel } from "@/features/tasks/components/task-status-badge";
import { ArrowUpRightIcon, CheckIcon, TaskIcon, ThreadIcon, UserIcon } from "@/icons";
import { t } from "@/lib/i18n";
import {
  leadGraphSignals,
  leadPhaseLabels,
  leadTaskGroup,
  ownsOriginalDelivery,
  type LeadGraphSignal,
} from "./lead-collaboration-state";
import { MagicMark, MagicMoment } from "./magic-moment";

type Assignment = MessageDelegationResult["assignments"][number];

type Route = {
  kind: "source" | "dispatch" | "return";
  taskId?: string;
  path: string;
  sharesSpine?: boolean;
};

type Props = {
  snapshot: MessageDelegationResult;
  lead: AgentDto | undefined;
  members: ReadonlyMap<string, AgentDto>;
  avatars: ReadonlyMap<string, string | null>;
  openTask: (id: string) => void;
  openThread?: (jumpToMessageId?: string) => void;
};

type Point = { x: number; y: number };
type Edge = "top" | "bottom" | "left" | "right";

function anchor(rect: DOMRect, edge: Edge, bounds: DOMRect): Point {
  const x = edge === "left" || edge === "right" ? rect[edge] : rect.left + rect.width / 2;
  const y = edge === "top" || edge === "bottom" ? rect[edge] : rect.top + rect.height / 2;
  return { x: x - bounds.left, y: y - bounds.top };
}

function verticalLink(from: Point, to: Point): string {
  const halfway = (from.y + to.y) / 2;
  return `M ${from.x} ${from.y} C ${from.x} ${halfway} ${to.x} ${halfway} ${to.x} ${to.y}`;
}

function horizontalLink(from: Point, to: Point): string {
  const halfway = (from.x + to.x) / 2;
  return `M ${from.x} ${from.y} C ${halfway} ${from.y} ${halfway} ${to.y} ${to.x} ${to.y}`;
}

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
  members,
  avatars,
  openTask,
  openThread,
}: Props) {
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

  const routeKeys = snapshot.assignments
    .map(
      (row) =>
        row.task_id +
        (ownsOriginalDelivery(row) ? "/original" : "") +
        (row.report_message_id ? "/reported" : ""),
    )
    .join(",");
  const gradient = useId();

  useLayoutEffect(() => {
    const surface = graph.current;
    if (!surface) return;
    const nodes = Array.from(surface.querySelectorAll<HTMLElement>("[data-graph-route]"));
    function position() {
      if (!surface) return;
      const bounds = surface.getBoundingClientRect();
      const boxes = new Map(
        nodes.map((node) => [node.dataset.graphRoute, node.getBoundingClientRect()]),
      );
      const sourceBox = boxes.get("source");
      const leadBox = boxes.get("lead");
      const returnBox = boxes.get("return");
      if (!sourceBox || !leadBox || !returnBox || bounds.width === 0) return;
      const horizontal =
        getComputedStyle(surface).getPropertyValue("--graph-flow").trim() === "horizontal";
      const reversed = returnBox.right < leadBox.left;
      const leadExit = anchor(leadBox, "bottom", bounds);
      const reportEntry = anchor(returnBox, "top", bounds);
      const tasks = nodes.flatMap((node) => {
        const taskId = node.dataset.graphTask;
        const rect = boxes.get(node.dataset.graphRoute);
        return taskId && rect ? [{ node, taskId, rect }] : [];
      });
      const firstTop = tasks[0]?.rect.top ?? leadBox.bottom;
      const singleRow = tasks.every(({ rect }) => Math.abs(rect.top - firstTop) < 1);
      const lastBottom = Math.max(leadExit.y, ...tasks.map(({ rect }) => rect.bottom - bounds.top));
      const dispatchBendY = (leadExit.y + firstTop - bounds.top) / 2;
      const returnBendY = (reportEntry.y + lastBottom) / 2;
      const next: Route[] = [
        {
          kind: "source",
          path: verticalLink(anchor(sourceBox, "bottom", bounds), anchor(leadBox, "top", bounds)),
        },
      ];
      for (const { node, taskId, rect } of tasks) {
        const inbound = reversed ? "right" : "left";
        const outbound = reversed ? "left" : "right";
        if (horizontal) {
          if (node.dataset.graphOriginal) {
            next.push({
              kind: "dispatch",
              taskId,
              path: horizontalLink(
                anchor(leadBox, outbound, bounds),
                anchor(rect, inbound, bounds),
              ),
            });
          }
          if (node.dataset.graphReported) {
            next.push({
              kind: "return",
              taskId,
              path: horizontalLink(
                anchor(rect, outbound, bounds),
                anchor(returnBox, inbound, bounds),
              ),
            });
          }
          continue;
        }
        const taskX = anchor(rect, "top", bounds).x;
        const centered = Math.abs(taskX - leadExit.x) < 1;
        const left = taskX < leadExit.x;
        if (node.dataset.graphOriginal) {
          const entry = anchor(rect, left && !centered ? "right" : "left", bounds);
          const spineX = centered ? 8 : leadExit.x;
          const path = singleRow
            ? verticalLink(leadExit, anchor(rect, "top", bounds))
            : railLink([
                leadExit,
                ...(centered
                  ? [
                      { x: leadExit.x, y: dispatchBendY },
                      { x: spineX, y: dispatchBendY },
                    ]
                  : []),
                { x: spineX, y: entry.y },
                entry,
              ]);
          next.push({ kind: "dispatch", taskId, path, sharesSpine: !singleRow });
        }
        if (node.dataset.graphReported) {
          const exit = anchor(rect, left && !centered ? "left" : "right", bounds);
          const railX = left && !centered ? 8 : bounds.width - 8;
          const path = singleRow
            ? verticalLink(anchor(rect, "bottom", bounds), reportEntry)
            : railLink([
                exit,
                { x: railX, y: exit.y },
                { x: railX, y: returnBendY },
                { x: reportEntry.x, y: returnBendY },
                reportEntry,
              ]);
          next.push({ kind: "return", taskId, path });
        }
      }
      setRoutes(next);
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(surface);
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, [routeKeys]);

  const reports = snapshot.assignments.flatMap((row) =>
    row.report_message_id ? [{ ...row, reportMessageId: row.report_message_id }] : [],
  );
  const completed = snapshot.assignments.filter((row) => row.status === "done").length;
  const total = snapshot.assignments.length;
  const highlightedTask = hoveredTask ?? focusedTask;
  const highlight =
    highlightedTask && snapshot.assignments.some((row) => row.task_id === highlightedTask)
      ? highlightedTask
      : null;
  const branchEvents = (taskId: string) => ({
    onPointerEnter: () => setHoveredTask(taskId),
    onPointerLeave: () => setHoveredTask(null),
    onFocus: () => setFocusedTask(taskId),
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
            <linearGradient id={gradient}>
              <stop offset="0" stopColor="#8fb3ea" stopOpacity="0" />
              <stop offset=".56" stopColor="#8fb3ea" stopOpacity=".7" />
              <stop offset="1" stopColor="#d89a4c" />
            </linearGradient>
          </defs>
          {routes.map((route) => {
            const row = snapshot.assignments.find((item) => item.task_id === route.taskId);
            const flying =
              route.kind === "dispatch"
                ? saw("dispatch", route.taskId)
                : route.kind === "return" && saw("report", route.taskId);
            return (
              <g key={route.kind + (route.taskId ?? "")}>
                <path
                  className="lead-graph-route"
                  data-kind={route.kind}
                  data-delivery={route.sharesSpine ? undefined : row?.delivery}
                  data-running={
                    (route.kind === "dispatch" &&
                      !route.sharesSpine &&
                      row &&
                      leadTaskGroup(row) === "active") ||
                    undefined
                  }
                  data-highlighted={highlight === route.taskId || undefined}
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

        <div className="lead-graph-origin">
          <button
            type="button"
            className="lead-graph-card lead-graph-source"
            data-graph-route="source"
            disabled={!openThread}
            onClick={() => openThread?.()}
          >
            <ThreadIcon aria-hidden="true" />
            <strong>{t("conversationShell.leadOpenSourceThread")}</strong>
            {openThread && <ArrowUpRightIcon aria-hidden="true" className="lead-graph-task-link" />}
          </button>

          <div className="lead-graph-card lead-graph-lead" data-graph-route="lead">
            <span className="lead-graph-owner">
              <span className="lead-graph-portrait">
                <Portrait agent={lead} avatars={avatars} size={AVATAR_PX.lg} />
                {leadOrbits && (
                  <span key={motion.version} className="lead-graph-orbit" aria-hidden="true" />
                )}
              </span>
              <strong dir="auto">{lead?.display_name || lead?.name || "Lead"}</strong>
              {lead && <small className="lead-graph-role">Lead</small>}
            </span>
            <span className="lead-graph-stage" data-state={snapshot.lead?.status}>
              <MagicMark />
              {t(
                snapshot.lead
                  ? leadPhaseLabels[snapshot.lead.status]
                  : "conversationShell.leadWaitingForProgress",
              )}
            </span>
            {total > 0 && (
              <div className="lead-graph-progress">
                <progress
                  max={total}
                  value={completed}
                  aria-label={t("conversationShell.leadCompletedTasks", { n: completed, total })}
                />
                <small aria-hidden="true">
                  {completed}/{total}
                </small>
              </div>
            )}
          </div>
        </div>

        <div
          className="lead-graph-branches"
          data-single={snapshot.assignments.length <= 1 || undefined}
        >
          {snapshot.assignments.length === 0 && (
            <div className="lead-graph-empty">
              <TaskIcon aria-hidden="true" />
              {t("conversationShell.leadGraphNoTasks")}
            </div>
          )}
          {snapshot.assignments.map((row) => {
            const agent = row.assignee_agent_id ? members.get(row.assignee_agent_id) : undefined;
            const name =
              agent?.display_name ||
              agent?.name ||
              (row.assignee_agent_id
                ? "Agent"
                : t(
                    row.assignee_user_id
                      ? "conversationShell.humanActor"
                      : "conversationShell.unassignedWork",
                  ));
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
                data-highlighted={highlight === row.task_id || undefined}
                {...branchEvents(row.task_id)}
                onClick={() => openTask(row.task_id)}
              >
                <strong className="lead-graph-task-title" title={row.title} dir="auto">
                  {row.title}
                </strong>
                <span className="lead-graph-owner">
                  <Portrait agent={agent} avatars={avatars} />
                  <span className="lead-graph-person" dir="auto">
                    {name}
                  </span>
                  <ArrowUpRightIcon className="lead-graph-task-link" aria-hidden="true" />
                </span>
                <span className="lead-graph-task-meta">
                  <small>#{row.task_number}</small>
                  <span className="lead-graph-task-state">{leadAssignmentStatus(row)}</span>
                </span>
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
