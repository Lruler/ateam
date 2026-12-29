import { it, expect } from "vitest";
import type { DirectPairListItem } from "@ateam/shared";
import { DEFAULT_TASK_FILTERS } from "./task-filters";
import { creationTarget } from "./task-destinations";

it("requires an explicit recipient on the global board and never offers archived pairs or other projects", () => {
  const group = { id: "group", workspaceId: "p", group: "workspace" as const, label: "General" };
  const pair: DirectPairListItem = {
    conversation_id: "dm",
    read_only: false,
    unread_count: 0,
    created_at: 1,
    counterpart: {
      kind: "human",
      status: "active",
      id: "peer",
      name: "Anne",
      display_name: "Anne",
      avatar_url: null,
      runtime: null,
    },
  };
  const options = (f: Partial<typeof DEFAULT_TASK_FILTERS>) =>
    creationTarget(
      { ...DEFAULT_TASK_FILTERS, ...f },
      [group],
      [pair, { ...pair, conversation_id: "old", read_only: true }],
      "Private",
    );
  expect(options({}).channelOptions.map((c) => c.id)).toEqual(["dm", "group"]);
  expect(options({}).defaultChannelId).toBeNull();
  expect(options({ container: "direct_messages" }).channelOptions.map((c) => c.id)).toEqual(["dm"]);
  expect(options({ workspaceId: "p" }).channelOptions).toEqual([group]);
  expect(options({ workspaceId: "other" }).channelOptions).toEqual([]);
  expect(options({ channelId: "group" }).defaultChannelId).toBe("group");
  expect(options({ channelId: "missing" }).defaultChannelId).toBeNull();
});
