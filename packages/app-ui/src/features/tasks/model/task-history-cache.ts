import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import { taskHistoryKey } from "./task-detail";

/** A first history read can predate the event or replay gap being reconciled. */
export function invalidateTaskHistory(client: QueryClient, taskId?: string): void {
  const filter: QueryFilters =
    taskId === undefined
      ? { queryKey: ["task-history"] }
      : { queryKey: taskHistoryKey(taskId), exact: true };
  for (const query of client.getQueryCache().findAll(filter)) {
    if (query.state.fetchStatus === "fetching" && query.state.data === undefined) {
      void client.cancelQueries({ queryKey: query.queryKey, exact: true });
    }
  }
  void client.invalidateQueries(filter);
}
