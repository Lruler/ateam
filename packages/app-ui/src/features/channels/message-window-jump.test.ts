import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { clusterFetchEpochKey, clusterMessagesKey } from "./message-cache-core";
import { usePrimeConversationMessages } from "./message-window";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

it("leaves the window unlocked and unmarked if an around response omits the unread reply", async () => {
  const client = new QueryClient();
  let primeAround!: ReturnType<typeof usePrimeConversationMessages>["primeAround"];
  function Reader() {
    primeAround = usePrimeConversationMessages().primeAround;
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Reader)));
  vi.mocked(api).mockResolvedValue({
    messages: [{ id: "root" }],
    stream_head_seq: 2,
    reply_counts_by_root: { root: 1 },
    has_more_before: false,
    has_more_after: false,
  });

  const result = await primeAround("channel", "unread", { threadRootId: "root" });

  expect(result).toEqual({ committed: false, reason: "not_found" });
  expect(client.getQueryData(clusterMessagesKey("channel", "root"))).toBeUndefined();
  expect(client.getQueryData(clusterFetchEpochKey("channel", "root"))).toBeUndefined();
});
