import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentDto } from "@ateam/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi } from "vitest";
import { AutomationDesk } from "./automation-desk";
import { t } from "@/lib/i18n";
const agents = [
  { id: "a", name: "Luna", created_by_user_id: "me" },
  { id: "outside", name: "Other owner", created_by_user_id: "other" },
] as AgentDto[];
vi.mock("@/router", async (original) => ({
  ...(await original<typeof import("@/router")>()),
  useNav: () => ({ go: vi.fn() }),
}));
vi.mock("@/features/session/current-user", () => ({ getCurrentUserId: () => "me" }));
vi.mock("@/features/agents/hooks/avatar-hooks", () => ({
  useAgentAvatarObjectUrls: () => new Map(),
}));
vi.mock("@/features/workspaces/hooks", () => ({ useChannelsForWorkspace: () => ({ data: [] }) }));
vi.mock("@/features/conversations/use-conversation-members", () => ({
  useConversationMembers: () => ({ members: [] }),
}));
vi.mock("@/features/direct-pairs/hooks", () => ({
  useDirectPairsList: () => ({ data: { direct_pairs: [] } }),
  findAgentDirectPair: () => ({ conversation_id: "mine" }),
}));
vi.mock("@/features/agents/automation/use-bot-index", () => ({
  useBotIndex: () => ({
    plans: [],
    signals: [],
    rules: [
      {
        owner: "a",
        runs: [],
        rule: {
          id: "one",
          title: "Private timer",
          workspace: "",
          conversation: "mine",
          quota: 3,
          consumed: 0,
          cadence: 3600,
        },
      },
      {
        owner: "a",
        runs: [],
        rule: {
          id: "two",
          title: "Group timer",
          workspace: "project",
          channel: "group",
          conversation: "room",
          quota: 3,
          consumed: 0,
          cadence: 86400,
        },
      },
    ],
  }),
}));
function render(project = "", params = "") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = createElement(AutomationDesk, {
    project,
    projects: [],
    agents,
    params: new URLSearchParams(params),
    jump: () => true,
  });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, view));
  client.clear();
  return html;
}
it("lists personal and project rules together while scoped project views exclude DMs", () => {
  const global = render();
  expect(global).toContain("Private timer");
  expect(global).toContain("Group timer");
  expect(global).not.toContain("Other owner");
  const scoped = render("project");
  expect(scoped).not.toContain("Private timer");
  expect(scoped).toContain("Group timer");
});
it("offers a personal schedule without a project or reviewer", () => {
  const html = render("", "compose=new");
  expect(html).toContain("Luna");
  expect(html).toContain('type="time"');
  expect(html).not.toContain(t("teamWork.botAdd"));
  expect(html).not.toContain("Other owner");
});
