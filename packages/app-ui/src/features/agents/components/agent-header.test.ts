import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentDto, AgentRuntimeStateDto } from "@ateam/shared";
import { afterEach, expect, it, vi } from "vitest";
import { clearCurrentUser, setCurrentUserId } from "@/features/session/current-user";
import { agentWorkStatus } from "../model/presence-projection";
import { AgentHeader } from "./agent-header";

vi.mock("@/components/layout/native-page-bar", () => ({
  iconMarkup: () => null,
  useNativeBar: () => ({ active: false }),
}));
vi.mock("@/features/local-preview/local-preview-context", () => ({
  useLocalPreviewOverlay: () => {},
}));
vi.mock("../hooks/hooks", () => ({ useAgentPresence: () => "away" }));
vi.mock("../hooks/avatar-hooks", () => ({ useAgentAvatarObjectUrl: () => null }));
vi.mock("./use-agent-interactions", () => ({ useAgentInteractions: () => ({ commands: [] }) }));
vi.mock("./delete-agent-dialog", () => ({ DeleteAgentDialog: () => null }));

const agent = {
  id: "a",
  name: "a",
  runtime: "claude",
  session_scope: "agent",
  created_by_user_id: "owner",
} as AgentDto;
const runtimeState = { seats: [{ status: "idle", queue_depth: 0 }] } as AgentRuntimeStateDto;

afterEach(clearCurrentUser);

it.each([
  { viewer: "owner", needsReply: false },
  { viewer: "owner", needsReply: true },
  { viewer: "other", needsReply: true },
])("matches the directory for $viewer when needsReply=$needsReply", ({ viewer, needsReply }) => {
  setCurrentUserId(viewer);
  const client = new QueryClient();
  client.setQueryData(["agents", "a", "bot-index", "owner"], {
    rules: [],
    attention: needsReply ? [{ kind: "question" }] : [],
  });
  const markup = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(AgentHeader, { agent, runtimeState, mode: "full", onDeleted: () => {} }),
    ),
  );
  const expected =
    viewer === "owner"
      ? agentWorkStatus("away", runtimeState.seats, needsReply)
      : agentWorkStatus("away");
  expect(markup).toContain(`aria-label="${expected.a11yLabel}"`);
  expect(markup).toContain(`title="${expected.detail}"`);
  expect(markup).toContain(expected.label);
});
