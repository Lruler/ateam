import type { RouteState } from "@/router";

type TaskDetailRoute = Pick<RouteState, "section" | "chatView" | "channelId" | "taskDetailId">;

export function resolveTaskDetailSurface(route: TaskDetailRoute): "board-pane" | "pane" | null {
  if (route.taskDetailId === null) {
    return null;
  }

  if (route.section === "tasks") {
    return "board-pane";
  }

  if (
    (route.section === "chat" || route.section === "activity") &&
    route.chatView === "channel" &&
    route.channelId !== null
  ) {
    return "pane";
  }

  return null;
}
