import "./task-board-columns.css";
import { TaskRowsSkeleton } from "./task-body-skeleton";
import { taskChannelLabel, taskWorkspaceId } from "../model/task-place.js";
import { TaskProgressOverview } from "./task-progress-overview";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  DirectMessageIcon,
  ProgressIcon,
  ViewIcon,
} from "@/icons";
import type { TaskStatus, TaskSummaryDto } from "@ateam/shared";
import { cn } from "@/lib/cn";
import {
  boardColumnTotal,
  boardCountLabel,
  type BoardAuthority,
  type BoardCounts,
} from "@/features/tasks/model/board-authority";
import {
  boardColumnCanGrow,
  boardVisibleItems,
  type BoardColumns,
} from "@/features/tasks/hooks/use-board";
import { useColumnEndSentinel } from "@/features/tasks/hooks/use-column-window";
import { taskStages, type TaskStage } from "@/navigation/project-studio";
import { MagicMark, playMagicMoment } from "@/features/tasks/message-delegation/magic-moment";
import type { ColumnWindow } from "@/features/tasks/model/column-window";
import { useRelativeTime } from "@/features/messages/hooks/use-relative-time";
import { ChannelIcon } from "@/components/channel-icon";
import { EventPerson } from "@/features/tasks/components/task-event-person";
import {
  TaskCardContextMenu,
  TaskStatusBadge,
  TaskStatusButton,
} from "@/features/tasks/components/task-status-badge";
import { t } from "@/lib/i18n";
import { copy } from "@/features/workspaces/delivery-model";

/** Shared status groups for the global board and a conversation's Tasks tab.
 * The parent owns the filter, pagination window and task mutations. */
const stageIcons = {
  todo: CircleIcon,
  in_progress: ProgressIcon,
  in_review: ViewIcon,
  done: CheckIcon,
  closed: ArchiveIcon,
} as const;

interface ColumnSpec {
  status: TaskStatus;
  label: string;
}

type RowPosition = {
  status: string;
  position?: { top: number; left: number };
};

export type TaskBoardView = "board" | "list";

function columnSpecs(view: TaskBoardView): ColumnSpec[] {
  const todo: ColumnSpec = { status: "todo", label: t("tasks.todo") };
  const inFlight: ColumnSpec[] = [
    { status: "in_progress", label: t("tasks.inProgress") },
    { status: "in_review", label: t("tasks.inReview") },
  ];
  const finished: ColumnSpec[] = [
    { status: "done", label: t("tasks.done") },
    { status: "closed", label: t("tasks.closed") },
  ];
  return view === "board" ? [todo, ...inFlight, ...finished] : [...inFlight, todo, ...finished];
}

export interface TaskBoardColumnsProps {
  view: TaskBoardView;
  onViewChange: (view: TaskBoardView) => void;
  stage?: TaskStage;
  onStageChange?: (stage: TaskStage) => void;
  reminders?: React.ReactNode;
  /** The per-status paged reads (`useBoardColumns`). */
  columns: BoardColumns;
  /** The per-status authoritative totals (`useBoardCounts`). */
  counts: BoardAuthority<BoardCounts>;
  /** When provided, show the stored workspace next to each task's conversation. */
  workspaceNames?: ReadonlyMap<string, string>;
  directNames?: ReadonlyMap<string, string>;
  /** The render bound this surface owns: the section and tab pass their live
   *  `columnWindow`. */
  window: ColumnWindow;
  isCollapsed: (status: TaskStatus) => boolean;
  onToggleCollapse: (status: TaskStatus) => void;
  onGrow: (status: TaskStatus) => void;
  onOpenTask: (taskId: string) => void;
  selectedTaskId?: string | null;
  canWriteTask?: (task: TaskSummaryDto) => boolean;
  onStatusChange: (taskId: string, next: TaskStatus) => void;
}

/** The task board region, with independent lanes on the board and one scroller in list view. */
export function TaskBoardColumns({
  view,
  onViewChange,
  stage = "all",
  onStageChange,
  reminders,
  columns,
  counts,
  directNames,
  workspaceNames,
  window,
  isCollapsed,
  onToggleCollapse,
  onGrow,
  onOpenTask,
  selectedTaskId,
  canWriteTask,
  onStatusChange,
}: TaskBoardColumnsProps): JSX.Element {
  const boardRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const selectedStatus = selectedTaskId
    ? (Object.keys(columns) as TaskStatus[]).find((status) =>
        columns[status].items.some((task) => task.id === selectedTaskId),
      )
    : undefined;
  useEffect(() => {
    const lanes = lanesRef.current;
    const selected = lanes?.querySelector<HTMLElement>("[data-task-row][data-task-selected]");
    const column = selected?.closest<HTMLElement>("[data-tasks-column]");
    if (view !== "board" || !selectedTaskId || !lanes || !column) return;

    const revealSelection = () => {
      const viewport = lanes.getBoundingClientRect();
      const activeLane = column.getBoundingClientRect();
      if (
        viewport.width &&
        (activeLane.left < viewport.left || activeLane.right > viewport.right)
      ) {
        lanes.scrollTo({
          left: lanes.scrollLeft + activeLane.left - viewport.left,
          behavior: "instant",
        });
      }
    };
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(lanes);
    return () => observer.disconnect();
  }, [selectedStatus, selectedTaskId, view]);
  const previousRows = useRef(new Map<string, RowPosition>());
  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      previousRows.current.clear();
      return;
    }
    const next = new Map<string, RowPosition>();
    const scrollTop = view === "list" ? board.scrollTop : 0;
    const scrollLeft = view === "list" ? board.scrollLeft : 0;
    for (const row of board.querySelectorAll<HTMLElement>("[data-task-row]")) {
      const id = row.dataset.taskId;
      const status = row.dataset.taskRowStatusValue;
      if (!id || !status) continue;
      const old = previousRows.current.get(id);
      if (view === "board") {
        next.set(id, { status });
        // Each lane clips its own scroll body, so settle the moved card in its destination.
        if (old && old.status !== status && row.animate) {
          row.animate(
            [
              { transform: "translateY(5px)", opacity: 0.8 },
              { transform: "translateY(0)", opacity: 1 },
            ],
            { duration: 180, easing: "ease-out" },
          );
        }
        continue;
      }
      const { top, left } = row.getBoundingClientRect();
      const position = { top: top + scrollTop, left: left + scrollLeft };
      next.set(id, { status, position });
      if (!old?.position || old.status === status || !row.animate) continue;
      const x = old.position.left - position.left;
      const y = old.position.top - position.top;
      if (Math.abs(x) + Math.abs(y) < 2) continue;
      row.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "translate(0, 0)" }], {
        duration: 310,
        easing: "cubic-bezier(.2,.65,.2,1)",
      });
    }
    previousRows.current = next;
  }, [columns, window, view]);

  const allSpecs = columnSpecs(view).filter((col) => stage === "all" || col.status === stage);
  const nonEmpty = allSpecs.filter(({ status }) => {
    const read = columns[status];
    return boardColumnTotal(counts, status) !== 0 || read.items.length > 0 || read.isError;
  });
  const specs =
    view === "board" && nonEmpty.length > 0
      ? allSpecs.filter(
          (column) =>
            (column.status !== "done" && column.status !== "closed") || nonEmpty.includes(column),
        )
      : nonEmpty;
  // Structural empty lanes take only a slim header until explicitly opened.
  // Loaded/error rows and a focused stage always get their normal width.
  const [openEmpty, expand] = useState<TaskStatus[]>([]);
  const emptyLane = (status: TaskStatus) =>
    view === "board" &&
    stage === "all" &&
    nonEmpty.length > 0 &&
    !nonEmpty.some((col) => col.status === status);
  const folded = (status: TaskStatus) =>
    emptyLane(status) ? !openEmpty.includes(status) : isCollapsed(status);
  function toggle(status: TaskStatus) {
    if (!emptyLane(status)) return onToggleCollapse(status);
    if (isCollapsed(status)) onToggleCollapse(status);
    expand((list) =>
      list.includes(status) ? list.filter((key) => key !== status) : [...list, status],
    );
  }
  function focusStatus(status: TaskStatus) {
    const board = boardRef.current;
    const section = board?.querySelector<HTMLElement>(
      `[data-tasks-column][data-status="${status}"]`,
    );
    const header = section?.querySelector<HTMLButtonElement>("[data-tasks-column-header]");
    if (!board || !section || !header) return;
    if (folded(status)) toggle(status);
    header.focus({ preventScroll: true });
    const behavior = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth";
    const lanes = lanesRef.current;
    if (view === "board" && lanes) {
      const offset = section.getBoundingClientRect().left - lanes.getBoundingClientRect().left;
      lanes.scrollTo({ left: lanes.scrollLeft + offset, behavior });
    } else {
      const stickyOffset = Number.parseFloat(getComputedStyle(header).top) || 0;
      board.scrollTo({
        top:
          board.scrollTop +
          section.getBoundingClientRect().top -
          board.getBoundingClientRect().top -
          stickyOffset -
          8,
        behavior,
      });
    }
    playMagicMoment(header, "meteor");
  }
  const group = (col: ColumnSpec) => (
    <StatusGroup
      key={col.status}
      view={view}
      scrollRootRef={boardRef}
      title={col.label}
      status={col.status}
      items={boardVisibleItems(columns[col.status], window, col.status)}
      total={boardColumnTotal(counts, col.status)}
      hasMore={boardColumnCanGrow(columns[col.status], window, col.status)}
      isLoading={columns[col.status].isLoading}
      isError={columns[col.status].isError}
      onRetry={columns[col.status].refetch}
      collapsed={folded(col.status)}
      directNames={directNames}
      workspaceNames={workspaceNames}
      onToggleCollapse={stage === "all" ? () => toggle(col.status) : undefined}
      onReachEnd={() => onGrow(col.status)}
      onOpenTask={onOpenTask}
      selectedTaskId={selectedTaskId}
      canWriteTask={canWriteTask}
      onStatusChange={onStatusChange}
    />
  );

  return (
    <div
      ref={boardRef}
      data-tasks-board
      data-task-view={view}
      data-task-stage={onStageChange ? stage : undefined}
      data-scroll-root
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 scrollbar-hide"
    >
      <div className="task-workflow-list">
        <div className="task-view-bar">
          {onStageChange && (
            <TaskStageFilters stage={stage} counts={counts} onChange={onStageChange} />
          )}
          {stage === "all" && (
            <TaskProgressOverview
              counts={counts}
              onFocusStatus={focusStatus}
              condensed={!!onStageChange || view === "board"}
            />
          )}
          <div className="task-view-switch" role="group" aria-label={t("taskPage.view")}>
            {(["board", "list"] as const).map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={view === option}
                className="focus-outline"
                onClick={() => onViewChange(option)}
              >
                <span data-task-view-mode={option} aria-hidden="true" />
                {t(option === "board" ? "taskPage.boardView" : "taskPage.listView")}
              </button>
            ))}
          </div>
        </div>
        {reminders}
        {specs.length === 0 ? (
          <p className="task-workspace-empty" role="status">
            {stage === "in_review" ? t("taskPage.noReviews") : t("taskPage.noTasks")}
          </p>
        ) : (
          <div
            className="task-stage-list"
            style={
              view === "board" && specs.some((col) => folded(col.status))
                ? {
                    gridTemplateColumns: specs
                      .map((col) =>
                        folded(col.status)
                          ? "minmax(4.8rem, 0.32fr)"
                          : "minmax(min(12rem, 83cqw),1fr)",
                      )
                      .join(" "),
                  }
                : undefined
            }
            ref={lanesRef}
            data-task-lanes={view === "board" || undefined}
          >
            {specs.map(group)}
          </div>
        )}
      </div>
    </div>
  );
}

const stageLabels = {
  all: "taskPage.allTasks",
  in_review: "taskPage.forReview",
  in_progress: "tasks.inProgress",
  done: "tasks.done",
} as const;

function TaskStageFilters({
  stage,
  counts,
  onChange,
}: {
  stage: TaskStage;
  counts: BoardAuthority<BoardCounts>;
  onChange: (stage: TaskStage) => void;
}) {
  return (
    <div className="task-stage-filters" role="group" aria-label={t("taskPage.filterStage")}>
      {taskStages.map((key) => (
        <button
          key={key}
          type="button"
          className="focus-outline"
          data-task-stage-filter={key}
          aria-pressed={stage === key}
          onClick={() => onChange(key)}
        >
          {key === "all" && <MagicMark />}
          {t(stageLabels[key])}
          {key === "in_review" && (
            <span className="task-review-total">
              {boardCountLabel(boardColumnTotal(counts, key))}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

// ── Group ──────────────────────────────────────────────────────────

function StatusGroup({
  view,
  scrollRootRef,
  title,
  status,
  items,
  total,
  hasMore,
  isLoading,
  isError,
  onRetry,
  collapsed,
  directNames,
  workspaceNames,
  onToggleCollapse,
  onReachEnd,
  onOpenTask,
  selectedTaskId,
  canWriteTask,
  onStatusChange,
}: {
  view: TaskBoardView;
  /** List groups use this shared scroller. Board lanes have their own body. */
  scrollRootRef: RefObject<HTMLDivElement | null>;
  title: string;
  status: TaskStatus;
  /** The rows this surface may render: the loaded prefix under its own window
   *  bound, never the whole group. */
  items: TaskSummaryDto[];
  /** The group's authoritative total under the current filters (counts face),
   *  which is what the header shows: bounding the body must not shrink the
   *  number. `null` while the counts face has not answered. */
  total: number | null;
  /** Anything left past the rendered rows, loaded or still on the server. */
  hasMore: boolean;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  collapsed: boolean;
  workspaceNames?: ReadonlyMap<string, string>;
  directNames?: ReadonlyMap<string, string>;
  onToggleCollapse?: () => void;
  onReachEnd: () => void;
  onOpenTask: (taskId: string) => void;
  selectedTaskId?: string | null;
  canWriteTask?: (task: TaskSummaryDto) => boolean;
  onStatusChange: (taskId: string, next: TaskStatus) => void;
}): JSX.Element {
  // A collapsed group renders only its header and reads nothing (the queries
  // are gated on the same store above the board, #task:1169), so it also arms
  // no observer.
  const sectionRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stuckOffsetRef = useRef<number | null>(null);
  const toggle = () => {
    // A header pinned over its own rows (compact sticky) has scrolled past the
    // group's top; collapsing would leave the reader far below the group.
    // Remember where the header sits so the group can be put back under it.
    const section = sectionRef.current;
    const header = headerRef.current;
    stuckOffsetRef.current =
      section &&
      header &&
      getComputedStyle(header).position === "sticky" &&
      header.getBoundingClientRect().top > section.getBoundingClientRect().top
        ? header.getBoundingClientRect().top
        : null;
    onToggleCollapse?.();
  };
  const StageIcon = stageIcons[status];
  const canGrow = !collapsed && !isError && hasMore;
  const sentinelRef = useRef<HTMLLIElement>(null);

  useLayoutEffect(() => {
    const offset = stuckOffsetRef.current;
    const section = sectionRef.current;
    const board = scrollRootRef.current;
    stuckOffsetRef.current = null;
    if (offset === null || !section || !board) {
      return;
    }
    board.scrollTop += section.getBoundingClientRect().top - offset;
  }, [collapsed, scrollRootRef]);

  useColumnEndSentinel({
    rootRef: view === "board" ? bodyRef : scrollRootRef,
    sentinelRef,
    hasMore: canGrow,
    renderedCount: items.length,
    onReachEnd,
  });

  const renderTask = (task: TaskSummaryDto) => (
    <li key={task.id}>
      <TaskRow
        task={task}
        selected={selectedTaskId === task.id}
        directNames={directNames}
        workspaceNames={workspaceNames}
        onOpen={() => onOpenTask(task.id)}
        onStatusChange={
          canWriteTask?.(task) === false ? undefined : (next) => onStatusChange(task.id, next)
        }
      />
    </li>
  );

  return (
    <section
      ref={sectionRef}
      data-tasks-column
      onDragEnter={collapsed ? () => onToggleCollapse?.() : undefined}
      data-status={status}
      className="flex flex-none flex-col"
    >
      {onToggleCollapse && (
        <button
          ref={headerRef}
          type="button"
          data-tasks-column-header
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? "tasks.expandColumn" : "tasks.collapseColumn", { title })}
          className={cn(
            "group/header relative flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-(--control-radius) px-3 text-left transition-colors hover:bg-bg-hover",
            collapsed ? "bg-bg-base" : "bg-bg-elevated",
          )}
        >
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-150",
              collapsed ? "text-text-muted" : "rotate-90 text-text-primary",
            )}
            aria-hidden
          />
          <span className="task-stage-icon" aria-hidden>
            <StageIcon size={16} />
          </span>
          <span
            data-task-group-title
            className={cn(
              "text-(length:--text-meta) font-semibold",
              // Collapsed terminal and empty groups recede; expanded headers read
              // in primary ink so every open section stands out at a glance.
              collapsed && (status === "done" || status === "closed")
                ? "text-text-muted"
                : "text-text-primary",
            )}
          >
            {title}
          </span>
          <span
            data-task-group-count
            className="text-(length:--text-meta) tabular-nums text-text-muted"
          >
            {boardCountLabel(total)}
          </span>
        </button>
      )}
      {collapsed ? null : (
        <div ref={bodyRef} data-tasks-column-body data-scroll-root={view === "board" || undefined}>
          {isLoading ? (
            <div role="status" aria-label={t("tasks.loadingTasks")}>
              <TaskRowsSkeleton />
            </div>
          ) : isError && items.length === 0 ? (
            <div className="task-stage-notice" role="status">
              <span>{t("tasks.couldntLoadTasks")}</span>
              <button type="button" className="focus-outline" onClick={onRetry}>
                {t("common.retry")}
              </button>
            </div>
          ) : items.length === 0 ? (
            total === 0 ? null : (
              <p className="flex h-9 items-center px-3 text-(length:--text-meta) text-text-muted">
                {t("tasks.emptyColumn")}
              </p>
            )
          ) : (
            <ul>
              {items.map(renderTask)}
              {isError && (
                <li className="task-stage-notice">
                  <span>{t("tasks.couldntLoadTasks")}</span>
                  <button type="button" className="focus-outline" onClick={onRetry}>
                    {t("common.retry")}
                  </button>
                </li>
              )}
              {/* Tail sentinel: grows the window as it comes into view, which is
                  also what asks for the next page. No visual of its own; a
                  spinner pinned to the tail would flicker on every local growth. */}
              {canGrow ? <li ref={sentinelRef} aria-hidden className="h-px" /> : null}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

// ── Row ────────────────────────────────────────────────────────────

function TaskRow({
  task,
  selected,
  directNames,
  workspaceNames,
  onOpen,
  onStatusChange,
}: {
  task: TaskSummaryDto;
  selected: boolean;
  workspaceNames?: ReadonlyMap<string, string>;
  directNames?: ReadonlyMap<string, string>;
  onOpen: () => void;
  onStatusChange?: (next: TaskStatus) => void;
}): JSX.Element {
  const { absolute, relative } = useRelativeTime(task.submitted_at ?? task.created_at);
  const channelLabel = taskChannelLabel(task);
  const workspaceId = taskWorkspaceId(task);
  const projectLabel =
    workspaceNames &&
    (workspaceId === null
      ? directNames?.get(task.place.conversation_id)
        ? [directNames.get(task.place.conversation_id), t("taskPage.privateTasks")].join(" · ")
        : t("taskPage.privateTasks")
      : (workspaceNames.get(workspaceId) ?? t("taskPage.unnamedWorkspace")));
  const sourceLabel = [projectLabel, channelLabel].filter(Boolean).join(" · ");
  const detailLabel = `${t("tasks.openTaskDetail")} #${task.task_number} · ${task.title}`;

  return (
    <TaskCardContextMenu status={task.status} onStatusChange={onStatusChange}>
      <div
        data-task-row
        data-task-selected={selected || undefined}
        data-task-number={task.task_number}
        data-task-id={task.id}
        data-task-row-status-value={task.status}
        className="relative flex h-9 min-w-0 items-center gap-4 rounded-(--control-radius) px-3 text-(length:--text-meta) text-text-muted transition-colors hover:bg-bg-hover"
      >
        {/* Stretched open target under the content, so a click anywhere opens
            the task while the status badge above it stays its own control. */}
        <button
          type="button"
          onClick={onOpen}
          aria-current={selected ? "true" : undefined}
          aria-label={sourceLabel ? `${detailLabel} · ${sourceLabel}` : detailLabel}
          title={sourceLabel ? `${task.title} · ${sourceLabel}` : task.title}
          className="absolute inset-0 z-0 focus-outline"
        />
        <span data-task-row-number className="pointer-events-none relative">
          #{task.task_number}
        </span>
        <span
          data-task-row-title
          dir="auto"
          title={task.title}
          className="pointer-events-none relative min-w-0 flex-1 truncate text-[13px] font-medium text-text-primary"
        >
          {task.title}
        </span>
        <span
          data-task-row-assignee
          className="pointer-events-none relative"
          title={task.assignee?.name}
        >
          {task.assignee ? (
            <EventPerson
              person={
                task.assignee.type === "agent"
                  ? { kind: "agent", id: task.assignee.id, name: task.assignee.name }
                  : { kind: "user", id: task.assignee.id, name: task.assignee.name }
              }
            />
          ) : (
            <span data-task-row-unassigned className="italic">
              {t("tasks.unassigned")}
            </span>
          )}
        </span>
        <span
          data-task-row-channel
          className="pointer-events-none relative"
          title={sourceLabel || undefined}
        >
          {sourceLabel && (
            <>
              {workspaceId === null ? (
                <DirectMessageIcon aria-hidden className="size-3 shrink-0 text-text-muted" />
              ) : (
                <ChannelIcon variant="utility" density="sm" className="shrink-0 text-text-muted" />
              )}
              {projectLabel && (
                <span data-task-row-project dir="auto">
                  {projectLabel}
                </span>
              )}
              {projectLabel && channelLabel && <span aria-hidden>·</span>}
              {channelLabel && (
                <span className="min-w-0 truncate" dir="auto">
                  {channelLabel}
                </span>
              )}
            </>
          )}
        </span>
        <span data-task-row-time className="pointer-events-none relative" title={absolute}>
          {task.submitted_at != null
            ? copy(
                `第 ${task.review_round ?? 1} 轮 · ${relative}提验`,
                `Round ${task.review_round ?? 1} · submitted ${relative}`,
              )
            : copy(`${relative}创建`, `Created ${relative}`)}
        </span>
        <span data-task-row-status className="relative z-(--z-raised) flex">
          {onStatusChange ? (
            <TaskStatusButton
              status={task.status}
              onChange={onStatusChange}
              accentDone
              className="w-full"
            />
          ) : (
            <TaskStatusBadge status={task.status} accentDone />
          )}
          <span data-task-row-spark className="pointer-events-none absolute inset-0" aria-hidden />
        </span>
      </div>
    </TaskCardContextMenu>
  );
}
