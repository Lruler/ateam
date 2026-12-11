import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { ConversationVisibility } from "@silverhand/shared";
import { directPairsKey } from "@/features/direct-pairs/hooks";
import { archivedChannelsKey, channelsKey, workspacesKey } from "@/features/workspaces/query-keys";
import { agentAuditChatsKey } from "../hooks/audit-hooks";
import { AgentChatsPane } from "./agent-chats-pane";

describe("agent chat channel identity from existing viewer lists", () => {
  it.each([
    ["active", "open", "private", "private-group-chat"],
    ["archived", "open", "private", "private-group-chat"],
    ["active", "open", "public", "group-chat"],
    ["active", "fixed", "private", "group-chat"],
    ["unknown", "open", "private", "group-chat"],
  ] as const)(
    "paints %s %s %s as %s without requesting channel detail",
    (list, roster, visibility: ConversationVisibility, icon) => {
      const client = new QueryClient();
      const item = { id: "ch", roster_policy: roster, visibility, is_member: true };
      client.setQueryData(workspacesKey, { items: [{ id: "w" }] });
      client.setQueryData(channelsKey("w"), { items: list === "active" ? [item] : [] });
      client.setQueryData(archivedChannelsKey("w"), list === "archived" ? [item] : []);
      client.setQueryData(directPairsKey, { direct_pairs: [] });
      client.setQueryData(agentAuditChatsKey("a"), {
        chats: [
          {
            placement_kind: "workspace",
            roster_policy: roster,
            conversation_id: "ch",
            workspace_id: "w",
            workspace_name: "Project",
            title: "review",
            archived_at: null,
            created_at: 1,
          },
        ],
      });
      const existing = client
        .getQueryCache()
        .getAll()
        .map((q) => q.queryHash);
      const html = renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client },
          createElement(AgentChatsPane, { agentId: "a", onOpenChat: () => {} }),
        ),
      );
      expect(html).toContain("icon-" + icon);
      expect(html.includes("<button")).toBe(list !== "unknown");
      expect(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.queryHash),
      ).toEqual(existing);
    },
  );
});
