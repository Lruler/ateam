import { api } from "@/lib/api";
import type { ProjectDeliveries } from "./delivery-types";

export type WorkSource = { channel_id: string; lead_agent_id: string | null; source: string };

// Share a single paged projection between reminders and the active group header.
// Keep only coordinates and labels, never a second copy of the report history.
export function projectAttention(id: string) {
  return {
    queryKey: ["workspaces", id, "deliveries", "reminders"],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const items = new Map<
        string,
        { id: string; title: string; channel_id: string; needsReview: boolean }
      >();
      const sources = new Map<string, WorkSource & { priority: number; at: number }>();
      const seen = new Set<string>();
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ limit: "100", ...(cursor ? { cursor } : {}) });
        const page: ProjectDeliveries = await api(
          "/api/projects/" + encodeURIComponent(id) + "/deliveries?" + query,
          { signal },
        );
        for (const item of page.items) {
          const needsReview = !!item.lead?.evidence && !item.lead.accepted;
          const { channel_id, lead_agent_id } = item;
          if (needsReview)
            items.set(item.id, { id: item.id, title: item.title, channel_id, needsReview });
          const source =
            item.delegation_source_id ?? (item.kind === "lead" ? item.source_message_id : null);
          if (!source) continue;
          const priority = item.tasks.some((t) => t.status === "in_review")
            ? 2
            : item.tasks.some((t) => t.status === "todo" || t.status === "in_progress")
              ? 1
              : 0;
          const old = sources.get(channel_id);
          if (
            priority &&
            (!old ||
              priority > old.priority ||
              (priority === old.priority && item.updated_at > old.at))
          ) {
            sources.set(channel_id, {
              channel_id,
              lead_agent_id,
              source,
              priority,
              at: item.updated_at,
            });
          }
        }
        cursor = page.next_cursor;
        if (cursor && seen.has(cursor)) throw new Error("Repeated project delivery cursor");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return { items: [...items.values()], sources: [...sources.values()] };
    },
    refetchInterval: 60000,
    staleTime: 15000,
    retry: false,
  };
}
