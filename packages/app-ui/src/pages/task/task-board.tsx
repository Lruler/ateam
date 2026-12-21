import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { DirectPairListItem } from "@ateam/shared";
import "./task-workspace.css";

import { copy } from "@/features/workspaces/delivery-model";
import "@/features/workspaces/deliveries.css";
import { FileIcon, PlusIcon, TaskIcon } from "@/icons";
import { Button } from "@/components/ui/button";
import { useCompactLayout } from "@/navigation/layout";
import { presentCounterpart } from "@/features/direct-pairs/counterpart-presentation";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import { useUpdateTaskStatus } from "@/features/tasks/hooks/hooks";
import { useKanbanColumnCollapse } from "@/features/tasks/hooks/use-kanban-column-collapse";
import { useTaskFilterOptions } from "@/features/tasks/hooks/use-task-filter-options";
import { useBoardColumns, useBoardCounts, useBoardFacets } from "@/features/tasks/hooks/use-board";
import { useColumnWindow } from "@/features/tasks/hooks/use-column-window";
import { DEFAULT_TASK_FILTERS, type TaskFilters } from "@/features/tasks/model/task-filters";
import { taskPlaceIsWritable } from "@/features/tasks/model/task-place";
import {
  TaskBoardColumns,
  type TaskBoardView,
} from "@/features/tasks/components/task-board-columns";
import { TaskToolbar } from "@/features/tasks/components/task-toolbar";
import {
  CreateTaskDialog,
  useCreateTaskSubmit,
  type CreateTaskTarget,
} from "@/features/tasks/components/create-task-dialog";
import { FloatingPaneChrome, PaneHeader, PaneShell } from "@/components/layout/pane-shell";
import { iconMarkup, useNativeBarPlatform } from "@/components/layout/native-page-bar";
import { t, useLocale } from "@/lib/i18n";

export interface TaskBoardProps {
  filters: TaskFilters;
  baselineFilters?: TaskFilters;
  directPair?: DirectPairListItem;
  onFiltersChange: (filters: TaskFilters) => void;
  onOpenTask: (taskId: string) => void;
  selectedTaskId?: string | null;
  onCommission?: (projectId: string, channel: string) => void;
  onOpenInbox?: (projectId: string) => void;
  onOpenDelivery?: (projectId: string) => void;
}

export const TaskBoard = memo(function TaskBoard({
  onOpenTask,
  selectedTaskId,
  onOpenInbox,
  onCommission,
  onOpenDelivery,
  filters,
  baselineFilters = {
    ...DEFAULT_TASK_FILTERS,
    workspaceId: filters.workspaceId,
    container: filters.container,
  },
  directPair,
  onFiltersChange: setFilters,
}: TaskBoardProps): JSX.Element {
  useLocale();

  const [createOpen, setCreateOpen] = useState(false);
  const [preferredView, setPreferredView] = useState<TaskBoardView | null>(null);
  const updateStatus = useUpdateTaskStatus();
  // Per-column render bound, local to THIS surface (#task:1885). Every write that
  // changes what the columns hold goes through `applyFilters` below, which resets
  // the window in the same commit.
  const { columnWindow, grow: growColumn, reset: resetColumnWindow } = useColumnWindow();
  useEffect(resetColumnWindow, [filters.workspaceId, resetColumnWindow]);
  const applyFilters = useCallback(
    (next: TaskFilters) => {
      setFilters(
        next.workspaceId === filters.workspaceId
          ? next
          : { ...DEFAULT_TASK_FILTERS, workspaceId: next.workspaceId, container: next.container },
      );
      resetColumnWindow();
    },
    [filters.workspaceId, resetColumnWindow, setFilters],
  );

  const { workspaceOptions, channelOptions } = useTaskFilterOptions();
  const selectedWorkspace = workspaceOptions.find((item) => item.id === filters.workspaceId);
  const workspaceNames = useMemo(
    () => new Map(workspaceOptions.map((item) => [item.id, item.label])),
    [workspaceOptions],
  );
  const project = selectedWorkspace?.owner_agent_id === null ? selectedWorkspace : undefined;

  // Collapse is read HERE, not only inside the column: a collapsed column must
  // render no body AND fetch none, so the gate has to reach the queries. The
  // column still receives the resolved bit + its toggle, so the store stays the
  // single source both surfaces share.
  const { isCollapsed, toggle: toggleCollapse } = useKanbanColumnCollapse("workspace");

  // The authority read faces (#task:1884): one paged query per column, the
  // per-status totals, and the filter menus' option sets. Every filter axis is
  // narrowed SERVER-side now — nothing here slices a full array, so the board's
  // cost no longer scales with the workspace's task count. Realtime freshness is
  // App's (`useTaskBoardRealtime` — one listener for both surfaces + the badge).
  const columns = useBoardColumns({
    filters,
    enabled: true,
    window: columnWindow,
    isCollapsed,
  });
  const counts = useBoardCounts(filters);
  const people = useBoardFacets(filters);

  const selectedChannelName = directPair
    ? presentCounterpart(directPair.counterpart).label
    : channelOptions.find((o) => o.id === filters.channelId)?.label;

  // A task must name a channel; seed the create picker from the current channel
  // FILTER only when it resolves to a real member-channel option (a thread-scoped
  // or ALL filter has no channel to pre-select — the actor picks one). On success
  // the dialog closes and the list refreshes in place; the new task is NOT opened
  // in a detail modal (shiki 2026-07-30). A scoped private board creates into
  // the verified conversation; the global board continues to offer channels.
  const conversationId = directPair?.conversation_id;
  const createTarget = useMemo<CreateTaskTarget>(() => {
    if (conversationId) return { kind: "locked", conversationId };
    const scopedChannels = filters.workspaceId
      ? channelOptions.filter((channel) => channel.workspaceId === filters.workspaceId)
      : channelOptions;
    const defaultChannelId = scopedChannels.some((channel) => channel.id === filters.channelId)
      ? filters.channelId
      : null;
    return { kind: "pick", channelOptions: scopedChannels, defaultChannelId };
  }, [channelOptions, conversationId, filters.channelId, filters.workspaceId]);
  const submitCreate = useCreateTaskSubmit();
  const directPairs = useDirectPairs();
  const knownPairs = directPair ? [directPair] : directPairs;
  const canCreate = directPair?.read_only !== true;
  const compact = useCompactLayout();
  const nativeBar = useNativeBarPlatform();
  const compactOverview = compact && !directPair && !filters.workspaceId && !filters.channelId;
  const title = selectedChannelName
    ? t("taskPage.tasksIn", { channel: selectedChannelName })
    : selectedWorkspace
      ? t("taskPage.workspaceTasks", { project: selectedWorkspace.label })
      : t("taskPage.tasks");

  return (
    <PaneShell
      className={compactOverview ? "task-workspace task-workspace-tab-root" : "task-workspace"}
    >
      <FloatingPaneChrome>
        <PaneHeader
          icon={<TaskIcon className="size-5" aria-hidden />}
          title={title}
          trailing={
            canCreate &&
            !compactOverview &&
            (compact ? (
              <button
                type="button"
                className="glass-surface glass-round focus-outline"
                onClick={() => setCreateOpen(true)}
                aria-label={t("taskPage.newTask")}
              >
                <PlusIcon size={20} />
              </button>
            ) : (
              <Button
                data-task-create
                variant="primary"
                className="ml-auto shrink-0 gap-1.5"
                onClick={() => setCreateOpen(true)}
              >
                <PlusIcon className="size-4" />
                {t("taskPage.newTask")}
              </Button>
            ))
          }
          nativeActions={[
            canCreate
              ? {
                  id: "create",
                  label: t("taskPage.newTask"),
                  icon: iconMarkup(PlusIcon),
                  run: () => setCreateOpen(true),
                }
              : null,
          ]}
        />

        <TaskToolbar
          onCreate={
            canCreate && compactOverview && !nativeBar ? () => setCreateOpen(true) : undefined
          }
          filters={filters}
          onChange={applyFilters}
          baselineFilters={baselineFilters}
          workspaceOptions={workspaceOptions}
          channelOptions={channelOptions}
          allChannelsLabel={t("taskPage.all")}
          people={people}
          trailing={
            !directPair && onOpenInbox ? (
              <div className="dl-actions">
                <button onClick={() => onOpenInbox(filters.workspaceId ?? "")}>
                  {t("teamWork.inbox")}
                </button>
                {project && onOpenDelivery && (
                  <button data-task-project-delivery onClick={() => onOpenDelivery(project.id)}>
                    <FileIcon className="size-3.5" />
                    {copy("项目变更", "Project changes")}
                  </button>
                )}
              </div>
            ) : null
          }
        />
      </FloatingPaneChrome>
      <TaskBoardColumns
        view={preferredView ?? (compact ? "list" : "board")}
        onViewChange={setPreferredView}
        columns={columns}
        counts={counts}
        workspaceNames={!directPair && !filters.workspaceId ? workspaceNames : undefined}
        window={columnWindow}
        isCollapsed={isCollapsed}
        onToggleCollapse={toggleCollapse}
        onGrow={growColumn}
        onOpenTask={onOpenTask}
        selectedTaskId={selectedTaskId}
        canWriteTask={(task) => taskPlaceIsWritable(task.place, knownPairs)}
        onStatusChange={(taskId, next) => updateStatus.mutate({ taskId, status: next })}
      />

      {canCreate && (
        <CreateTaskDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          target={createTarget}
          onCommission={onCommission}
          onSubmit={submitCreate}
        />
      )}
    </PaneShell>
  );
});
