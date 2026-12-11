import { ChannelIcon } from "@/components/channel-icon";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRightIcon } from "@/icons";
import { localeTag, t } from "@/lib/i18n";
import "./project-agent-swimlanes.css";

type Lane = {
  id: string;
  name: string;
  content: ReactNode;
};

type Node = {
  id: string;
  agentId: string;
  at: number;
  startedAt?: number;
  kind: "task" | "commit" | "change" | "artifact" | "turn";
  title: string;
  fullTitle?: string;
  summary?: string;
  channelTitle: string;
  sourceKind: "workspace" | "direct_pair";
  label: string;
  actionLabel: string;
};

type Handoff = {
  fromId?: string;
  fromAgentId?: string;
  toId: string;
  label: string;
};

type SwimlaneProps = {
  lanes: readonly Lane[];
  nodes: readonly Node[];
  handoffs: readonly Handoff[];
  startAt: number;
  endAt: number;
  onOpen: (id: string) => void;
};

type Point = { x: number; y: number };

type PositionedNode = Node &
  Point & {
    left: number;
    top: number;
    width: number;
    height: number;
  };

type PositionedLane = Lane & {
  offset: number;
  size: number;
  baseline: number;
};

const narrowAt = 620;
const narrowAxisWidth = 43;
const narrowMinLaneWidth = 88;
const narrowTurnLaneWidth = 104;
const axisPadding = 18;
const cardHeight = 62;
const turnCardHeight = 100;
const cardGap = 8;
const minute = 60_000;
const tickIntervals = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720];

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

function nodeHeight(node: Node) {
  return node.kind === "turn" ? turnCardHeight : cardHeight;
}

function makeTimeScale(start: number, end: number, size: number) {
  const duration = Math.max(1, end - start);
  return (at: number) =>
    axisPadding + clamp((at - start) / duration, 0, 1) * (size - 2 * axisPadding);
}

function timelineTicks(start: number, end: number, axisSize: number, compact: boolean) {
  const duration = end - start;
  const segments = Math.max(1, Math.floor(axisSize / (compact ? 86 : 105)));
  const target = duration / segments / minute;
  const step = (tickIntervals.find((interval) => interval >= target) ?? target) * minute;
  const midnight = new Date(start);
  midnight.setHours(0, 0, 0, 0);
  const offset = midnight.getTime();
  const ticks = [start];
  if (step >= minute) {
    for (let at = offset + Math.ceil((start - offset) / step) * step; at < end; at += step) {
      if (at - start > step / 2 && end - at > step / 2) ticks.push(at);
    }
  }
  if (end > start) ticks.push(end);
  return ticks;
}

function layoutSwimlanes(
  { lanes, nodes, startAt, endAt }: SwimlaneProps,
  width: number,
  contentHeights: ReadonlyMap<string, number>,
) {
  const compact = width < narrowAt;
  const rosterWidth = compact ? narrowAxisWidth : clamp(Math.round(width * 0.22), 154, 208);
  const columnWidth = Math.max(
    nodes.some((node) => node.kind === "turn") ? narrowTurnLaneWidth : narrowMinLaneWidth,
    (width - rosterWidth) / Math.max(lanes.length, 1),
  );
  const plotWidth = compact ? rosterWidth + columnWidth * lanes.length : width - rosterWidth;
  const byAgent = new Map(lanes.map((lane) => [lane.id, [] as Node[]]));
  for (const node of nodes) byAgent.get(node.agentId)?.push(node);
  for (const items of byAgent.values()) {
    items.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  const compactExtent = (items: Node[]) =>
    items.reduce((total, item) => total + nodeHeight(item) + cardGap, 0);
  const narrowHeight = Math.max(
    406,
    ...[...byAgent.values()].map((items) => compactExtent(items) + 86),
  );
  const timePosition = makeTimeScale(startAt, endAt, compact ? narrowHeight : plotWidth);
  const positionedNodes = new Map<string, PositionedNode>();
  const positionedLanes: PositionedLane[] = [];
  let plotHeight = 0;

  for (const [index, lane] of lanes.entries()) {
    const items = byAgent.get(lane.id) ?? [];
    if (compact) {
      const offset = rosterWidth + index * columnWidth;
      const x = offset + 8;
      const cardWidth = Math.min(columnWidth - 20, 188);
      let nextTop = 10;
      let remainingHeight = compactExtent(items);
      for (const item of items) {
        const y = timePosition(item.at);
        const height = nodeHeight(item);
        const lastTop = narrowHeight - 10 - remainingHeight + cardGap;
        const top = clamp(y + 9, nextTop, lastTop);
        positionedNodes.set(item.id, { ...item, x, y, left: x + 8, top, width: cardWidth, height });
        nextTop = top + height + cardGap;
        remainingHeight -= height + cardGap;
      }
      positionedLanes.push({ ...lane, offset, size: columnWidth, baseline: x });
      continue;
    }

    const tracks: { right: number; height: number }[] = [];
    const hasTurn = items.some((item) => item.kind === "turn");
    const cardWidth = hasTurn ? clamp(plotWidth / 3.9, 150, 204) : clamp(plotWidth / 4.2, 128, 166);
    const cards = items.map((item) => {
      const x = timePosition(item.at);
      const left = clamp(x - cardWidth / 2, 8, plotWidth - cardWidth - 8);
      const available = tracks.findIndex(({ right }) => right + cardGap <= left);
      const track = available === -1 ? tracks.length : available;
      const height = nodeHeight(item);
      tracks[track] = {
        right: left + cardWidth,
        height: Math.max(height, tracks[track]?.height ?? 0),
      };
      return { item, x, left, track, height };
    });
    let cardArea = 10;
    const trackOffsets = tracks.map(({ height }) => {
      const offset = cardArea;
      cardArea += height + cardGap;
      return offset;
    });
    const size = Math.max(
      items.length ? cardArea + 24 : 72,
      (contentHeights.get(lane.id) ?? 0) + 22,
    );
    const baseline = plotHeight + size - 18;
    for (const { item, x, left, track, height } of cards) {
      const top = baseline - cardArea + trackOffsets[track]! - 6;
      positionedNodes.set(item.id, {
        ...item,
        x,
        y: baseline,
        left,
        top,
        width: cardWidth,
        height,
      });
    }
    positionedLanes.push({ ...lane, offset: plotHeight, size, baseline });
    plotHeight += size;
  }

  return {
    compact,
    rosterWidth,
    columnWidth,
    plotWidth,
    plotHeight: compact ? narrowHeight : plotHeight,
    timePosition,
    positionedLanes,
    positionedNodes,
  };
}

function connector(
  from: Point,
  to: Point,
  points: readonly PositionedNode[],
  crossSize: number,
  compact: boolean,
) {
  // Run the cross-lane part in a gap between cards, in either orientation.
  const startLane = compact ? from.x : from.y;
  const endLane = compact ? to.x : to.y;
  const startTime = compact ? from.y : from.x;
  const endTime = compact ? to.y : to.x;
  const laneMin = Math.min(startLane, endLane);
  const laneMax = Math.max(startLane, endLane);
  const blocked = points.flatMap((node): [number, number][] => {
    const laneStart = compact ? node.left : node.top;
    const laneEnd = laneStart + (compact ? node.width : node.height);
    if (laneStart > laneMax || laneEnd < laneMin) return [];
    const timeStart = compact ? node.top : node.left;
    const timeEnd = timeStart + (compact ? node.height : node.width);
    return [[timeStart - 3, timeEnd + 3]];
  });
  blocked.push([startTime - 12, startTime + 12], [endTime - 12, endTime + 12]);
  const preferred = (startTime + endTime) / 2;
  const candidates = [preferred, 4, crossSize - 4, ...blocked.flatMap(([min, max]) => [min, max])];
  const bend =
    candidates
      .filter((position) => position >= 4 && position <= crossSize - 4)
      .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))
      .find((position) => blocked.every(([min, max]) => position <= min || position >= max)) ?? 4;
  const towardEnd = Math.sign(endLane - startLane);
  const towardBend = Math.sign(bend - startTime);
  const towardTarget = Math.sign(endTime - bend);
  const firstCorner = Math.min(8, Math.abs(bend - startTime) - 6);
  const lastCorner = Math.min(8, Math.abs(endTime - bend) - 9);
  const xy = (lane: number, time: number) => (compact ? `${lane} ${time}` : `${time} ${lane}`);
  const middleLane = (startLane + endLane) / 2;
  return {
    path: [
      `M${xy(startLane, startTime + 6 * towardBend)}`,
      `L${xy(startLane, bend - firstCorner * towardBend)}`,
      `Q${xy(startLane, bend)} ${xy(startLane + firstCorner * towardEnd, bend)}`,
      `L${xy(endLane - lastCorner * towardEnd, bend)}`,
      `Q${xy(endLane, bend)} ${xy(endLane, bend + lastCorner * towardTarget)}`,
      `L${xy(endLane, endTime - 9 * towardTarget)}`,
    ].join(" "),
    labelX: compact ? middleLane : bend,
    labelY: compact ? bend : middleLane,
  };
}

export function ProjectAgentSwimlanes(props: SwimlaneProps) {
  const { lanes, handoffs, onOpen, startAt, endAt } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const [{ width, contentHeights }, setDimensions] = useState({
    width: 820,
    contentHeights: new Map<string, number>(),
  });
  const laneKey = JSON.stringify(lanes.map((lane) => lane.id));

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const contents = [...viewport.querySelectorAll<HTMLElement>("[data-swimlane-content]")];
    const measure = () => {
      const measuredWidth = viewport.clientWidth;
      if (measuredWidth < 1) return;
      const measuredHeights = new Map(
        contents.map((element) => [element.dataset.swimlaneContent!, element.offsetHeight]),
      );
      setDimensions((previous) => {
        if (
          previous.width === measuredWidth &&
          previous.contentHeights.size === measuredHeights.size &&
          [...measuredHeights].every(([id, height]) => previous.contentHeights.get(id) === height)
        ) {
          return previous;
        }
        return { width: measuredWidth, contentHeights: measuredHeights };
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    for (const element of contents) observer.observe(element);
    return () => observer.disconnect();
  }, [laneKey]);

  const arrowId = useId();
  const {
    compact,
    rosterWidth,
    columnWidth,
    plotWidth,
    plotHeight,
    timePosition,
    positionedLanes,
    positionedNodes,
  } = layoutSwimlanes(props, width, contentHeights);
  const laneById = new Map(positionedLanes.map((lane) => [lane.id, lane]));
  const ticks = timelineTicks(startAt, endAt, compact ? plotHeight : plotWidth, compact);
  const timeFormat = new Intl.DateTimeFormat(localeTag, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  const points = [...positionedNodes.values()];
  const links = handoffs.flatMap((handoff) => {
    const to = positionedNodes.get(handoff.toId);
    const fromNode = handoff.fromId ? positionedNodes.get(handoff.fromId) : undefined;
    const fromLane = handoff.fromAgentId ? laneById.get(handoff.fromAgentId) : undefined;
    if (!to || (!fromNode && !fromLane)) return [];
    if ((fromNode?.agentId ?? fromLane?.id) === to.agentId) return [];
    const from =
      fromNode ??
      (compact ? { x: fromLane!.baseline, y: to.y } : { x: to.x, y: fromLane!.baseline });
    return [
      {
        ...handoff,
        to,
        from,
        hasSourceNode: Boolean(fromNode),
        sourceName: fromLane?.name ?? laneById.get(fromNode?.agentId ?? "")?.name,
        ...connector(from, to, points, compact ? plotHeight : plotWidth, compact),
      },
    ];
  });

  return (
    <section
      className="project-agent-swimlanes"
      aria-label={t("projects.swimlanes")}
      data-compact={compact}
    >
      <div className="project-agent-legend">
        <span>
          <i data-symbol="task" aria-hidden />
          {t("tasks.task")}
        </span>
        <span>
          <i data-symbol="commit" aria-hidden />
          {t("projects.timelineCommit")}
        </span>
        <span>
          <i data-symbol="output" aria-hidden />
          {t("projects.swimlaneOutputs")}
        </span>
        <span>
          <i data-symbol="handoff" aria-hidden />
          {t("projects.swimlaneHandoff")}
        </span>
      </div>
      <div
        ref={viewportRef}
        className="project-agent-viewport focus-outline"
        tabIndex={plotWidth > width ? 0 : undefined}
        role="group"
        aria-label={t("projects.swimlaneAgents")}
      >
        <div
          className="project-agent-grid"
          style={{
            gridTemplateColumns: compact
              ? `${rosterWidth}px repeat(${lanes.length}, ${columnWidth}px)`
              : `${rosterWidth}px minmax(0, 1fr)`,
            gridTemplateRows: compact
              ? `auto ${plotHeight}px`
              : `34px ${positionedLanes.map((lane) => `${lane.size}px`).join(" ")}`,
            width: compact ? plotWidth : undefined,
          }}
        >
          <div className="project-agent-roster-label">
            {compact ? "" : t("projects.swimlaneAgents")}
          </div>
          {!compact && (
            <div className="project-agent-time-axis" aria-hidden>
              {ticks.map((at, index) => (
                <time
                  key={at}
                  style={{ left: timePosition(at) }}
                  data-align={index === 0 ? "start" : index === ticks.length - 1 ? "end" : "center"}
                >
                  {timeFormat.format(at)}
                </time>
              ))}
            </div>
          )}
          {positionedLanes.map((lane, index) => (
            <div
              className="project-agent-lane"
              key={lane.id}
              style={{ gridColumn: compact ? index + 2 : 1, gridRow: compact ? 1 : index + 2 }}
            >
              <div data-swimlane-content={lane.id}>{lane.content}</div>
            </div>
          ))}
          <div
            className="project-agent-plot"
            style={{ gridColumn: compact ? "1 / -1" : 2, gridRow: "2 / -1" }}
          >
            {positionedLanes.map((lane, index) => (
              <div
                key={lane.id}
                className="project-agent-lane-shading"
                data-shaded={index % 2 === 1}
                style={
                  compact
                    ? { left: lane.offset, width: lane.size }
                    : { top: lane.offset, height: lane.size }
                }
              />
            ))}
            <svg className="project-agent-lines" width={plotWidth} height={plotHeight} aria-hidden>
              <defs>
                <marker
                  id={arrowId}
                  viewBox="0 0 8 8"
                  markerWidth="7"
                  markerHeight="7"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M1 1 7 4 1 7" fill="none" stroke="var(--accent)" strokeWidth="1.35" />
                </marker>
              </defs>
              {ticks.map((at) => {
                const position = timePosition(at);
                return compact ? (
                  <line
                    key={at}
                    className="project-agent-guide"
                    x1={rosterWidth}
                    y1={position}
                    x2={plotWidth}
                    y2={position}
                  />
                ) : (
                  <line
                    key={at}
                    className="project-agent-guide"
                    x1={position}
                    y1={0}
                    x2={position}
                    y2={plotHeight}
                  />
                );
              })}
              {positionedLanes.map(({ id, baseline }) =>
                compact ? (
                  <line
                    key={id}
                    className="project-agent-baseline"
                    x1={baseline}
                    y1={0}
                    x2={baseline}
                    y2={plotHeight}
                  />
                ) : (
                  <line
                    key={id}
                    className="project-agent-baseline"
                    x1={0}
                    y1={baseline}
                    x2={plotWidth}
                    y2={baseline}
                  />
                ),
              )}
              {points.map((node) => (
                <line
                  key={node.id}
                  className="project-agent-stem"
                  x1={node.x}
                  y1={node.y}
                  x2={clamp(node.x, node.left + 5, node.left + node.width - 5)}
                  y2={clamp(node.y, node.top + 1, node.top + node.height - 1)}
                />
              ))}
              {links.map((link, index) => (
                <g className="project-agent-handoff" key={`${link.toId}:${index}`}>
                  {!link.hasSourceNode && <circle cx={link.from.x} cy={link.from.y} r={4} />}
                  <path d={link.path} markerEnd={`url(#${arrowId})`} />
                </g>
              ))}
            </svg>
            {compact && (
              <div className="project-agent-time-gutter" style={{ width: rosterWidth }} aria-hidden>
                {ticks.map((at) => (
                  <time
                    className="project-agent-vertical-time"
                    key={at}
                    style={{ top: timePosition(at) }}
                  >
                    {timeFormat.format(at)}
                  </time>
                ))}
              </div>
            )}
            {links
              .filter(() => links.length === 1)
              .map((link, index) => (
                <span
                  key={`${link.toId}:${index}`}
                  className="project-agent-handoff-label"
                  style={{ left: clamp(link.labelX, 55, plotWidth - 55), top: link.labelY }}
                  aria-hidden
                >
                  {link.label}
                </span>
              ))}
            {points.map((node) => {
              const time = timeFormat.format(node.at);
              const start =
                node.startedAt != null && node.startedAt < node.at
                  ? timeFormat.format(node.startedAt)
                  : time;
              const timeRange = start === time ? time : `${start}–${time}`;
              const incoming = links
                .filter((link) => link.toId === node.id)
                .map((link) => [link.label, link.sourceName].filter(Boolean).join(" · "));
              const origin =
                node.sourceKind === "direct_pair" ? t("messages.directMessage") : node.channelTitle;
              const accessibleName = [
                node.actionLabel,
                laneById.get(node.agentId)?.name,
                timeRange,
                node.label,
                node.fullTitle ?? node.title,
                node.summary,
                origin,
                ...incoming,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <button
                  type="button"
                  key={node.id}
                  className="project-agent-point"
                  style={{ left: node.left, top: node.top, width: node.width, height: node.height }}
                  data-kind={node.kind}
                  aria-label={accessibleName}
                  title={accessibleName}
                  onClick={() => onOpen(node.id)}
                >
                  <span
                    aria-hidden
                    className="project-agent-anchor"
                    style={{ left: node.x - node.left, top: node.y - node.top }}
                  />
                  <span className="project-agent-point-meta">
                    <time dateTime={new Date(node.at).toISOString()}>
                      {compact ? time : timeRange}
                    </time>
                    {node.label && <span>{node.label}</span>}
                    <ArrowUpRightIcon className="project-agent-point-arrow size-3" aria-hidden />
                  </span>
                  <strong dir="auto">{node.title}</strong>
                  {node.kind === "turn" && (
                    <span className="project-agent-point-summary">{node.summary}</span>
                  )}
                  {origin && (
                    <small dir="auto">
                      {node.sourceKind !== "direct_pair" && (
                        <ChannelIcon variant="utility" density="sm" />
                      )}{" "}
                      {origin}
                    </small>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
