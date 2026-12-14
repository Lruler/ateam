import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { attentionModesKey } from "@/features/attention/hooks";
import { messageUnreadByConversationKey } from "@/features/channels/message-unread";
import { channelsKey } from "@/features/workspaces/query-keys";
import { directPairsKey } from "@/features/direct-pairs/hooks";
import { favoritesKey } from "@/features/workspaces/favorites";
import { WorkspaceBranch } from "./workspaces-panel";
import { DirectMessagesGroup } from "./direct-messages-panel";

afterEach(() => vi.unstubAllGlobals());
function render(client: QueryClient, element: ReactElement, expanded: boolean) {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      key.startsWith("ateam:layout.sidebar-section.") ? (expanded ? "1" : "0") : null,
  });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
}

const project = createElement(WorkspaceBranch, {
  workspace: { id: "p", name: "Project", owner_agent_id: null, unread: 7, created_at: 1 },
  ctx: {
    selectedChannelId: "current",
    onSelectChannel: vi.fn(),
    onCreateChannel: vi.fn(),
    onOpenProject: vi.fn(),
    onOpenProjectTasks: vi.fn(),
    onOpenWorkspaceSettings: vi.fn(),
    ownerAgentAvatarUrls: new Map(),
  },
});
const channels = ["current", "public", "starred"].map((id) => ({
  id,
  title: id + " discussion",
  visibility: id === "public" ? "public" : "private",
  roster_policy: "open",
  is_member: id !== "public",
  created_at: 1,
  archived_at: null,
}));
const viewerSort = {
  list_key: "channels:p",
  modes: {},
  entries: [{ entity_id: "starred", starred_at: 0, rank: null, last_accessed_at: null }],
};
it("counts the same discoverable rows it reveals, and hides even the selected channel when collapsed", () => {
  const client = new QueryClient();
  client.setQueryData(channelsKey("p"), { items: channels, viewerSort });
  const closed = render(client, project, false);
  expect(closed).toMatch(/data-sidebar-count[^>]*>2</);
  expect(closed).toContain("icon-folder ");
  expect(closed).toMatch(/aria-label="New group chat in Project"/);
  expect(closed).not.toContain("<ul");
  expect(closed).toMatch(
    /aria-label="Unread"[^>]+data-sidebar-unread-dot[^>]+data-unread-tier="loud"/,
  );
  const open = render(client, project, true);
  expect(open).toMatch(/data-sidebar-count[^>]*>2</);
  expect(open).toContain("icon-folder-open ");
  expect(open).toContain("current discussion");
  expect(open).toContain("public discussion");
  expect(open).not.toContain("starred discussion");
});
it("shows a chat dot only for an eligible unread count and clears it with the live projection", () => {
  const client = new QueryClient();
  client.setQueryData(channelsKey("p"), { items: channels, viewerSort });
  const unreadKey = messageUnreadByConversationKey("p");
  const modesKey = attentionModesKey("p");
  const setUnread = (current: number) =>
    client.setQueryData(unreadKey, {
      total: current,
      by_conversation: { current, public: 9 },
      latest_by_conversation: {},
    });
  const setMode = (mode: "all" | "mentions" | "mute", directed = 0) =>
    client.setQueryData(modesKey, {
      muted: false,
      channels: [
        { conversation_id: "current", mode, effective_mode: mode, directed_unread_count: directed },
        { conversation_id: "public", mode: "all", effective_mode: "all", directed_unread_count: 0 },
      ],
    });

  setUnread(3);
  setMode("all");
  const loud = render(client, project, true);
  expect(loud).toMatch(
    /aria-label="3 new"[^>]+data-sidebar-unread-dot[^>]+data-unread-tier="loud"/,
  );
  expect(loud).not.toContain('aria-label="9 new"');

  setMode("mentions");
  expect(render(client, project, true)).toMatch(
    /data-sidebar-unread-dot[^>]+data-unread-tier="quiet"/,
  );

  setMode("mute");
  expect(render(client, project, true)).not.toContain("data-sidebar-unread-dot");

  setMode("mute", 1);
  expect(render(client, project, true)).toMatch(
    /aria-label="1 new"[^>]+data-sidebar-unread-dot[^>]+data-unread-tier="loud"/,
  );

  setMode("all");
  setUnread(0);
  expect(render(client, project, true)).not.toContain("data-sidebar-unread-dot");
});
it("distinguishes a directory that has not loaded from an empty group", () => {
  const client = new QueryClient();
  expect(render(client, project, false)).not.toContain("data-sidebar-count");
  client.setQueryData(channelsKey("p"), { items: [], viewerSort });
  expect(render(client, project, false)).toMatch(/data-sidebar-count[^>]*>0</);
});
it("hides selected and unread direct messages under their count until expanded", () => {
  const client = new QueryClient();
  const pairs = ["Alice", "Bob"].map((name, i) => ({
    conversation_id: name,
    unread_count: i * 3,
    read_only: false,
    created_at: i,
    counterpart: {
      status: "active",
      kind: "human",
      id: name,
      name,
      display_name: name,
      avatar_url: null,
      runtime: null,
    },
  }));
  client.setQueryData(directPairsKey, { direct_pairs: pairs });
  client.setQueryData(favoritesKey, {
    items: [],
    viewer_sort: { list_key: "favorites", modes: {}, entries: [] },
  });
  const group = createElement(DirectMessagesGroup, {
    selectedChannelId: "Alice",
    onSelectDirectPair: vi.fn(),
  });
  const closed = render(client, group, false);
  expect(closed).toMatch(/data-sidebar-count[^>]*>2</);
  expect(closed).not.toContain("<ul");
  expect(closed).toContain("data-sidebar-unread-dot");
  const open = render(client, group, true);
  expect(open).toContain("Alice");
  expect(open).toContain("Bob");
  expect(open).toMatch(
    /aria-label="3 new"[^>]+data-sidebar-unread-dot[^>]+data-unread-tier="loud"/,
  );
  client.setQueryData(directPairsKey, {
    direct_pairs: pairs.map((pair) => ({ ...pair, unread_count: 0 })),
  });
  expect(render(client, group, true)).not.toContain("data-sidebar-unread-dot");
});

it("keeps the compose action reachable with an empty private-chat list", () => {
  const client = new QueryClient();
  client.setQueryData(directPairsKey, { direct_pairs: [] });
  const group = createElement(DirectMessagesGroup, {
    selectedChannelId: null,
    onSelectDirectPair: vi.fn(),
    onCompose: vi.fn(),
  });
  const closed = render(client, group, false);
  expect(closed).toMatch(/aria-label="New direct message"/);
  expect(closed).not.toContain("<ul");
});

it("shows eligible Agent home conversations in the same private list without repeating starred or direct rows", () => {
  const client = new QueryClient();
  const home = { id: "home", name: "Lin", owner_agent_id: "agent-lin", created_at: 1 };
  const first = {
    id: "intro",
    workspace_id: home.id,
    placement_kind: "workspace",
    roster_policy: "fixed",
    visibility: "private",
    title: "Onboarding",
    is_member: true,
    archived_at: null,
  };
  client.setQueryData(channelsKey(home.id), {
    items: [
      first,
      { ...first, id: "notes", title: "Notes" },
      { ...first, id: "duplicate", title: "duplicate side row" },
      { ...first, id: "star", title: "starred side row" },
      { ...first, id: "blocked", title: "blocked side row", is_member: false },
    ],
    viewerSort,
  });
  client.setQueryData(directPairsKey, {
    direct_pairs: [
      {
        conversation_id: "duplicate",
        unread_count: 0,
        counterpart: {
          status: "active",
          kind: "human",
          id: "bob",
          name: "Bob",
          display_name: "Bob",
        },
      },
    ],
  });
  client.setQueryData(favoritesKey, { items: [{ entity_id: "star" }] });
  client.setQueryData(messageUnreadByConversationKey(home.id), {
    by_conversation: { intro: 2 },
  });
  const group = createElement(DirectMessagesGroup, {
    selectedChannelId: null,
    agentHomes: [home],
    onSelectChannel: vi.fn(),
    onSelectDirectPair: vi.fn(),
  });
  const closed = render(client, group, false);
  expect(closed).toMatch(/data-sidebar-count[^>]*>3</);
  expect(closed).toContain("data-sidebar-unread-dot");
  expect(closed).not.toContain("data-agent-private-chat");

  const open = render(client, group, true);
  expect(open).toContain("Bob");
  expect(open).toContain('data-agent-private-chat="intro"');
  expect(open).toContain("Lin · Notes");
  expect(open).toContain('aria-label="2 new"');
  expect(open).not.toContain("duplicate side row");
  expect(open).not.toContain("starred side row");
  expect(open).not.toContain("blocked side row");
});
