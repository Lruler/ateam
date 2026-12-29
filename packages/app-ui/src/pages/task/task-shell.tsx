import { DEFAULT_TASK_FILTERS, type TaskFilters } from "../../features/tasks/model/task-filters";
import { SectionLayer } from "@/components/layout/section-layer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import type { DirectPairListItem } from "@ateam/shared";
import { PaneHeader, PaneShell } from "@/components/layout/pane-shell";
import { SplitPane } from "@/components/layout/split-pane";
import { useDirectPairPane } from "@/features/direct-pairs/hooks";
import { useCompactLayout } from "@/navigation/layout";
import { useNavigationDriver } from "@/navigation/provider";
import { taskStage, taskStageUrl } from "@/navigation/project-studio";
import { TaskDetailPanel } from "@/features/tasks/components/task-detail-panel";
import { taskContainerBaseline } from "@/features/tasks/model/task-container";
import { TaskIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { routes, useNav, useRouteState } from "@/router";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { resolveTaskDetailSurface } from "@/features/tasks/model/task-detail-surface";
import { TaskBoard } from "./task-board";

export function TaskShell({
  onJump,
  mounted = true,
  visible = true,
}: {
  onJump: (target: MessageJumpTarget) => boolean;
  mounted?: boolean;
  visible?: boolean;
}) {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const directScope = pathname === routes.tasks() ? params.get("direct") : null;
  const direct = useDirectPairPane(directScope);
  const isTaskPage = pathname === routes.tasks();
  const stage = taskStage(search);
  const scope = isTaskPage ? (params.get("project") ?? "") : "";
  const workspaceId = scope || null;
  const [savedFilters, saveFilters] = useState<TaskFilters>(DEFAULT_TASK_FILTERS);
  const filters =
    savedFilters.workspaceId === workspaceId
      ? savedFilters
      : { ...DEFAULT_TASK_FILTERS, workspaceId };
  const route = useRouteState();
  const nav = useNav();
  function setFilters(next: TaskFilters) {
    saveFilters(next);
    if (isTaskPage && (next.workspaceId ?? "") !== scope) {
      const nextParams = new URLSearchParams(search);
      nextParams.set("project", next.workspaceId ?? "");
      nav.go(`${pathname}?${nextParams}`, { replace: true });
    }
  }
  const openTaskRef = useRef(nav.openTask);
  openTaskRef.current = nav.openTask;
  const editingRef = useRef(false);
  const openingControl = useRef<HTMLElement | null>(null);

  const openTask = useCallback((id: string) => {
    if (editingRef.current) return;
    const control = document.activeElement;
    if (control instanceof HTMLElement && control.closest("[data-task-row]")) {
      openingControl.current = control;
    }
    openTaskRef.current(id);
  }, []);
  const taskId =
    (directScope === null || direct.kind === "ready") &&
    resolveTaskDetailSurface(route) === "board-pane"
      ? route.taskDetailId
      : null;
  const compact = useCompactLayout();
  const { registerLeaveGuard } = useNavigationDriver();
  const setEditing = useCallback((editing: boolean) => {
    editingRef.current = editing;
  }, []);
  const closeTask = () => {
    if (editingRef.current) return;
    nav.closeTask();
    const control = openingControl.current;
    openingControl.current = null;
    if (control?.isConnected) control.focus({ preventScroll: true });
  };

  useEffect(
    () => registerLeaveGuard(() => !mounted || taskId === null || !editingRef.current),
    [registerLeaveGuard, taskId, mounted],
  );

  if (!mounted) return null;

  const board =
    directScope === null ? (
      <TaskBoard
        filters={filters}
        onFiltersChange={setFilters}
        onOpenTask={openTask}
        selectedTaskId={taskId}
        creating={isTaskPage && params.get("create") === "1"}
        finishCreating={() => {
          params.delete("create");
          nav.go(pathname + "?" + params, { replace: true });
        }}
        onJump={visible ? onJump : undefined}
        stage={stage}
        onStageChange={(next) => {
          if (editingRef.current || next === stage) return;
          nav.go(taskStageUrl(search, next), { replace: true });
        }}
        onOpenDelivery={(projectId) => nav.go(routes.project(projectId))}
      />
    ) : direct.kind === "ready" ? (
      <DirectTaskBoard
        key={directScope}
        pair={direct.pair}
        onOpenTask={openTask}
        selectedTaskId={taskId}
      />
    ) : (
      <PaneShell>
        <PaneHeader
          title={t("taskPage.conversationTasks")}
          icon={<TaskIcon className="size-4" />}
        />
        <p className="px-4 py-3 text-sm text-text-muted" role="status">
          {direct.kind === "resolving"
            ? t("common.loading")
            : direct.kind === "error"
              ? t("common.somethingWrong")
              : t("taskPage.conversationUnavailable")}
        </p>
      </PaneShell>
    );

  const detail = taskId ? (
    <TaskDetailPanel
      key={taskId}
      taskId={taskId}
      directConversationId={directScope ?? undefined}
      onEditingChange={setEditing}
      onClose={compact ? undefined : closeTask}
      onJump={onJump}
      focusOnMount={!compact && openingControl.current?.matches(":focus-visible") === true}
    />
  ) : null;

  return (
    <SectionLayer visible={visible}>
      <div
        className="flex h-full min-w-0 flex-1"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || !taskId || editingRef.current)
            return;
          if (
            event.target instanceof Element &&
            event.target.closest('[role="dialog"], [role="menu"], [data-popover-frame]')
          )
            return;
          event.preventDefault();
          closeTask();
        }}
      >
        <SplitPane
          left={board}
          right={detail}
          stacked={compact}
          defaultRatio={0.57}
          minRatio={0.4}
          maxRatio={0.67}
          storageKey="ateam.taskDetailRatio"
        />
      </div>
    </SectionLayer>
  );
}

function DirectTaskBoard({
  pair,
  onOpenTask,
  selectedTaskId,
}: {
  pair: DirectPairListItem;
  onOpenTask: (taskId: string) => void;
  selectedTaskId: string | null;
}) {
  const conversationId = pair.conversation_id;
  const baselineFilters = useMemo(
    () => taskContainerBaseline({ kind: "direct_pair", conversationId }),
    [conversationId],
  );
  const [filters, setFilters] = useState(baselineFilters);

  return (
    <TaskBoard
      directPair={pair}
      baselineFilters={baselineFilters}
      filters={filters}
      onFiltersChange={setFilters}
      onOpenTask={onOpenTask}
      selectedTaskId={selectedTaskId}
    />
  );
}
