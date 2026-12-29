import { QueryClient } from "@tanstack/react-query";
import { handleViewerChannelRemoved } from "@/features/channels/viewer-channel-removal";
import { handleViewerWorkspaceRemoved } from "@/features/workspaces/viewer-removal-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { type TurnContext } from "@ateam/shared";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { contextTurns, readTurnContext, turnContextKey } from "../model/turn-context";
import { AgentTurnUsage } from "./turn-usage";
import { TurnMaterials } from "./chat-turn-sidebar";
import { TurnContextBody } from "./turn-context-panel";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
const usage = {
  source: "codex" as const,
  input_tokens: 80,
  output_tokens: 20,
  cached_input_tokens: 50,
  reasoning_tokens: 6,
};
const event = {
  id: 9,
  agent_id: "agent",
  kind: "turn_end" as const,
  created_at: 123,
  payload: { usage },
};
const data: TurnContext = {
  anchor: 9,
  agent_id: "agent",
  complete: true,
  scope: "agent",
  session: "continued",
  first_at: 14,
  last_at: 123,
  compactions: 1,
  received: 1,
  partial: false,
  tools: [{ name: "Read", count: 2 }],
  inputs: [
    {
      message_id: "m",
      sender: "Ada",
      channel: "Design",
      direct: false,
      kind: "assignment",
      task_number: 5,
      excerpt: "<svg>report",
      truncated: true,
      historical: true,
      attachments: ["brief.md"],
      handoffs: [{ number: 3, excerpt: "verified", truncated: false }],
    },
  ],
};

describe("turn context inspector", () => {
  it("keeps calls and input groups on separate tabs, including unknown outcomes", () => {
    const choice = { ...contextTurns([event])[0]!, name: "Lead", receipts: [], replies: ["reply"] };
    const render = (tab: "context" | "tools") =>
      renderToStaticMarkup(
        createElement(TurnMaterials, {
          choice,
          tab,
          change: () => {},
          data: {
            ...data,
            calls: [
              { name: "Read", at: 45, outcome: "success", elapsed_ms: 30 },
              { name: "Read", at: 100, outcome: null, elapsed_ms: null },
            ],
          },
        }),
      );
    const context = render("context");
    expect(context).toContain("verified");
    expect(context).toContain("brief.md");
    expect(context).not.toContain('class="turn-call"');
    const tools = render("tools");
    expect(tools).not.toContain("brief.md");
    expect(tools).toContain(t("agents.callUnknown"));
    expect(tools).toContain(t("agents.callSuccess"));
    expect(tools.match(/class="turn-call"/g)).toHaveLength(2);
  });

  it("uses the same link sources in chat and the agent dialog without adding links to deliveries", () => {
    const url = "https://docs.example.org/guide";
    const mixed = {
      ...data,
      inputs: [
        {
          ...data.inputs[0]!,
          excerpt: "Check [guide](" + url + ") now.",
          truncated: false,
          handoffs: [{ number: 3, excerpt: url, truncated: false }],
        },
      ],
    };
    const tab = "links" as const;
    const props = { data: mixed, tab, change: () => {} };
    const sidebar = renderToStaticMarkup(
      createElement(TurnMaterials, {
        ...props,
        choice: { ...contextTurns([event])[0]!, name: "Lead", receipts: [], replies: [] },
      }),
    );
    const dialog = renderToStaticMarkup(createElement(TurnContextBody, props));
    for (const html of [sidebar, dialog]) {
      expect(html.match(/href="https:\/\/docs.example.org\/guide"/g)).toHaveLength(1);
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain(t("agents.contextHandoff", { number: 3 }));
      expect(html).toContain("Ada");
      expect(html).toContain("Design");
      expect(html).not.toContain("Check ");
      expect(html).not.toContain("brief.md");
      expect(html).not.toContain('class="turn-call"');
    }
    const message = renderToStaticMarkup(
      createElement(TurnContextBody, { ...props, tab: "context" }),
    );
    expect(message.replace(/<[^>]*>/g, "")).toContain("Check guide now.");
    expect(message).not.toContain("[guide](");
    expect(message).toContain("brief.md");
  });

  it("refreshes pending material on a tool result before the end of the turn", () => {
    const events = [
      event,
      { ...event, id: 10, kind: "tool_call" as const },
      { ...event, id: 11, kind: "tool_output" as const },
    ];
    expect(contextTurns(events)[0]).toMatchObject({ id: 11, pending: true });
    expect(contextTurns([...events].reverse())[0]).toMatchObject({ id: 11, pending: true });
    expect(contextTurns([event, events[2]!])[0]).toMatchObject({ id: 9, pending: false });
    expect(contextTurns([...events, { ...event, id: 12 }])[0]).toMatchObject({
      id: 12,
      pending: false,
    });
  });

  it("bounds the initial tool list without hiding the full count", () => {
    const html = renderToStaticMarkup(
      createElement(TurnMaterials, {
        choice: { ...contextTurns([event])[0]!, name: "Lead", receipts: [], replies: [] },
        tab: "tools",
        change: () => {},
        data: {
          ...data,
          tools: [{ name: "Read", count: 70 }],
          calls: Array.from({ length: 70 }, (_, at) => ({
            name: "Read",
            at,
            outcome: null,
            elapsed_ms: null,
          })),
        },
      }),
    );
    expect(html.match(/class="turn-call"/g)).toHaveLength(5);
    expect(html).toContain(t("agents.showAll"));
    expect(html).toContain(">70<");
  });

  it("clears a shared turn before rechecking membership on channel or workspace loss", () => {
    const qc = new QueryClient();
    const key = [...turnContextKey, "viewer", "agent", undefined, 9];
    qc.setQueryData(key, data);
    handleViewerChannelRemoved(qc, {
      workspaceId: "ws",
      channelId: "chat",
      mode: "visibility-loss",
    });
    expect(qc.getQueryData(key)).toBeUndefined();
    qc.setQueryData(key, data);
    handleViewerWorkspaceRemoved(qc, "ws");
    expect(qc.getQueryData(key)).toBeUndefined();
    qc.clear();
  });

  it("deduplicates a replay, keeps turns without usage, switches the unfinished tail to its terminal event", () => {
    const receipt = { ...event, id: 10, kind: "message_received" as const, payload: { count: 1 } };
    const events = [
      receipt,
      event,
      { ...event, id: 11, kind: "tool_call" as const },
      { ...event, id: 12, kind: "text" as const },
      { ...event, id: 3, payload: null },
      event,
    ];
    const choices = contextTurns(events);
    expect(choices.map((choice) => [choice.id, choice.pending, choice.usage])).toEqual([
      [11, true, undefined],
      [9, false, usage],
      [3, false, undefined],
    ]);
    expect(contextTurns([...events, { ...event, id: 13 }]).map(({ id }) => id)).toEqual([13, 9, 3]);
    expect(contextTurns([{ ...event, kind: "session_init" }])).toEqual([]);
    expect(renderToStaticMarkup(createElement(AgentTurnUsage, { events: [receipt] }))).toContain(
      t("agents.turnContext"),
    );
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it("only requests the selected source and verifies the returned turn before display", async () => {
    const signal = new AbortController().signal;
    const mock = vi.mocked(api);
    const shared = contextTurns([event])[0]!;
    const room = contextTurns([{ ...event, conversation_id: "room/one" }])[0]!;
    mock.mockResolvedValueOnce(data).mockResolvedValueOnce({ ...data, scope: "conversation" });
    expect(await readTurnContext(shared, signal)).toEqual(data);
    expect((await readTurnContext(room, signal)).scope).toBe("conversation");
    expect(mock.mock.calls.map(([url]) => url)).toEqual([
      "/api/agents/agent/activity/9/context",
      "/api/agents/agent/activity/9/context?conversation_id=room%2Fone",
    ]);
    for (const invalid of [
      { agent_id: "wrong" },
      { scope: "conversation" },
      { anchor: 10 },
      { complete: false },
      { session: "not-measured" },
    ]) {
      mock.mockResolvedValueOnce({ ...data, ...invalid });
      await expect(readTurnContext(shared, signal)).rejects.toThrow();
    }
  });

  it("escapes delivered content, marks inferred sources and keeps cache and reasoning inside totals", () => {
    const html = renderToStaticMarkup(
      createElement(TurnContextBody, { data, usage, tab: "context", change: () => {} }),
    ).replace(/<[^>]*>/g, "");
    for (const text of [
      "Ada",
      "Design",
      "brief.md",
      "&lt;svg&gt;report…",
      "verified",
      t("agents.turnLinks"),
      t("agents.turnResults"),
      "100 tokens",
      t("agents.contextHistorical"),
      t("agents.contextContinued"),
      t("agents.contextHandoff", { number: 3 }),
    ]) {
      expect(html).toContain(text);
    }
    const tools = renderToStaticMarkup(
      createElement(TurnContextBody, { data, usage, tab: "tools", change: () => {} }),
    ).replace(/<[^>]*>/g, "");
    expect(tools).toContain("Read×2");
    expect(tools).toContain(t("agents.onlyCallCount"));
    expect(tools).toContain(t("agents.turnNoDetails"));
    expect(tools).not.toContain(t("agents.callSuccess"));
    expect(html).not.toContain("156 tokens");
    expect(html).not.toContain("<svg>report");
  });

  it("distinguishes hidden input, missing token data and unfinished turns", () => {
    const html = renderToStaticMarkup(
      createElement(TurnContextBody, {
        tab: "context",
        change: () => {},
        data: { ...data, partial: true, inputs: [] },
      }),
    );
    expect(html).toContain(t("agents.contextPartial"));
    expect(html).toContain(t("agents.contextNoTokens"));
    expect(html).not.toContain("0 tokens");
    const pending = renderToStaticMarkup(
      createElement(TurnContextBody, {
        tab: "context",
        change: () => {},
        data: { ...data, complete: false },
      }),
    );
    expect(pending).toContain(t("agents.contextAwaitTokens"));
  });
});
