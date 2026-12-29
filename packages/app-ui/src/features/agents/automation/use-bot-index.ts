import { useQueries } from "@tanstack/react-query";
import type { AgentDto } from "@ateam/shared";
import { getCurrentUserId } from "@/features/session/current-user";
import { callRule } from "./automation-service";
import type { Assignment, Signal } from "./bot-model";
export function useBotIndex(agents: AgentDto[]) {
  const user = getCurrentUserId();
  const owned = agents.filter((a) => user && a.created_by_user_id === user);
  const queries = useQueries({
    queries: owned.map((a) => ({
      queryKey: ["agents", a.id, "bot-index", user],
      queryFn: ({ signal }: { signal: AbortSignal }) => callRule(a.id, { action: "list" }, signal),
      retry: false,
      staleTime: 3000,
      refetchInterval: 12000,
      refetchOnWindowFocus: true,
    })),
  });
  const rules: Assignment[] = [],
    plans: Assignment[] = [],
    signals: (Signal & { agent: AgentDto })[] = [];
  queries.forEach(({ data, isError }, i) => {
    const agent = owned[i];
    if (!agent || !data || isError) return;
    for (const rule of data.rules)
      (rule.reviewer ? plans : rules).push({
        owner: agent.id,
        rule,
        runs: (data.runs ?? []).filter((r) => r.rule === rule.id),
      });
    for (const item of data.attention ?? []) {
      // Older servers also list review tasks, which already have their own board column.
      if (item.kind === "question" || item.kind === "notice") signals.push({ ...item, agent });
    }
  });
  return {
    plans,
    rules,
    signals,
    loading: queries.some((q) => q.isPending),
    failed: queries.some((q) => q.isError),
    refresh: () => queries.forEach((q) => void q.refetch()),
  };
}
