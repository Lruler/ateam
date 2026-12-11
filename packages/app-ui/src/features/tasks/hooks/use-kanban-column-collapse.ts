import { useSyncExternalStore } from "react";
import type { TaskStatus } from "@silverhand/shared";

type BoardSurface = "conversation" | "workspace";

// A conversation's task list keeps terminal groups compact. The workspace
// board has a dedicated completion register and shows Done on first visit.
// An explicit choice is shared by both surfaces for the rest of the session.
let overrides: ReadonlyMap<TaskStatus, boolean> = new Map();
const listeners = new Set<() => void>();

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

function snapshot() {
  return overrides;
}

function isCollapsed(
  state: ReadonlyMap<TaskStatus, boolean>,
  status: TaskStatus,
  surface: BoardSurface,
): boolean {
  return (
    state.get(status) ?? (status === "closed" || (status === "done" && surface === "conversation"))
  );
}

function setCollapsed(status: TaskStatus, value: boolean): void {
  if (overrides.get(status) === value) return;
  overrides = new Map(overrides).set(status, value);
  for (const notify of listeners) notify();
}

export function toggleColumnCollapse(
  status: TaskStatus,
  surface: BoardSurface = "conversation",
): void {
  setCollapsed(status, !isCollapsed(overrides, status, surface));
}

/** A deep link needs the row visible even if its group was closed manually. */
export function expandColumn(status: TaskStatus): void {
  if (isCollapsed(overrides, status, "conversation")) setCollapsed(status, false);
}

export interface KanbanColumnCollapse {
  isCollapsed: (status: TaskStatus) => boolean;
  toggle: (status: TaskStatus) => void;
}

export function useKanbanColumnCollapse(
  surface: BoardSurface = "conversation",
): KanbanColumnCollapse {
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  return {
    isCollapsed: (status) => isCollapsed(state, status, surface),
    toggle: (status) => toggleColumnCollapse(status, surface),
  };
}
