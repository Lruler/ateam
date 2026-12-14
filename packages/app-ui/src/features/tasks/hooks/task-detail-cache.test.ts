import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { type ServerFrame, type TaskDetailDto } from "@ateam/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { taskDetailKey, taskHistoryKey } from "../model/task-detail";
import { removeChannelFromTasks, retainTaskDetailUpdates } from "./hooks";

const ws = vi.hoisted(() => {
  const listeners = new Set<(frame: ServerFrame) => void>();
  const unsubscribe = vi.fn();
  return {
    listeners,
    unsubscribe,
    subscribeViewerScope: vi.fn(() => ({ unsubscribe })),
    onWsFrame: vi.fn((listener: (frame: ServerFrame) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    isCurrentViewerScope: (scope: string) => scope === "viewer:viewer",
  };
});

vi.mock("@/lib/ws-client", () => ws);

const task: TaskDetailDto = {
  id: "task",
  task_number: 2,
  place: {
    kind: "workspace",
    workspace_id: "project",
    conversation_id: "revoked",
    channel_name: "Review",
  },
  thread_root_id: null,
  status: "in_progress",
  title: "Prior authorized title",
  content: "Privately readable details",
  assignee: null,
  creator: { type: "user", id: "viewer", name: "Viewer" },
  created_at: 1,
  closed_at: null,
  last_editor: null,
  last_edited_at: null,
  source_message_id: null,
  nav: { kind: "unavailable" },
};

beforeEach(() => {
  ws.listeners.clear();
  vi.clearAllMocks();
});

it("shares one viewer subscription for a task until its last observer leaves, without dropping gap recovery", () => {
  const qc = new QueryClient();
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  qc.setQueryData(taskDetailKey(task.id), task);
  qc.setQueryData(taskHistoryKey(task.id), []);

  const first = retainTaskDetailUpdates(qc, task.id);
  const second = retainTaskDetailUpdates(qc, task.id);
  expect(ws.subscribeViewerScope).toHaveBeenCalledTimes(1);
  expect(ws.listeners.size).toBe(1);

  const emit = (frame: ServerFrame) => {
    for (const listener of ws.listeners) listener(frame);
  };
  emit({
    type: "event",
    scope: "viewer:viewer",
    kind: "task_changed",
    payload: { task_id: task.id, kind: "edit" },
  } as ServerFrame);
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: taskDetailKey(task.id), exact: true });

  first();
  expect(ws.unsubscribe).not.toHaveBeenCalled();
  invalidate.mockClear();
  emit({ type: "snapshot_required", scope: "viewer:viewer" } as ServerFrame);
  expect(invalidate.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
    taskHistoryKey(task.id),
    taskDetailKey(task.id),
  ]);

  second();
  expect(ws.unsubscribe).toHaveBeenCalledTimes(1);
  expect(ws.listeners.size).toBe(0);
  retainTaskDetailUpdates(qc, task.id)();
  expect(ws.subscribeViewerScope).toHaveBeenCalledTimes(2);
});

it("clears a mounted task immediately on access loss and settles on the authoritative 404", async () => {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const key = taskDetailKey(task.id);
  qc.setQueryData(key, task);
  qc.setQueryData(taskDetailKey("dormant"), { ...task, id: "dormant" });
  const unrelated = {
    ...task,
    id: "unrelated",
    place: { ...task.place, conversation_id: "intact" },
  };
  qc.setQueryData(taskDetailKey("unrelated"), unrelated);

  const notFound = new ApiError(404, "Not Found", "");
  const queryFn = vi.fn(async () => {
    throw notFound;
  });
  const observer = new QueryObserver(qc, { queryKey: key, queryFn });
  const updates: unknown[] = [];
  const unsubscribe = observer.subscribe((result) => updates.push(result.data));

  try {
    expect(observer.getCurrentResult().data).toEqual(task);
    expect(queryFn).not.toHaveBeenCalled();

    removeChannelFromTasks(qc, task.place.conversation_id);

    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(updates).toContain(undefined);
    expect(qc.getQueryState(taskDetailKey("dormant"))).toBeUndefined();
    expect(qc.getQueryData(taskDetailKey("unrelated"))).toEqual(unrelated);
    await vi.waitFor(() => expect(observer.getCurrentResult().error).toBe(notFound));
    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(queryFn).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
    qc.clear();
  }
});
