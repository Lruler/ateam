import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { MESSAGE_PAGE_LIMIT, MESSAGE_WINDOW_PAGES } from "@/features/channels/message-cache-core";
import { messagePreloadEdge, type MessagePreloadDirection } from "./message-preload-direction";

it("settles a folded activity window without alternating pages until the reader changes direction", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requested: number[] = [];
  const size = MESSAGE_PAGE_LIMIT.regular;
  const observer = new InfiniteQueryObserver(client, {
    queryKey: ["folded-activity-window"],
    initialPageParam: undefined as { before?: number; after?: number } | undefined,
    maxPages: MESSAGE_WINDOW_PAGES,
    queryFn: async ({ pageParam }) => {
      const end =
        pageParam?.before !== undefined
          ? pageParam.before - 1
          : pageParam?.after !== undefined
            ? Math.min(350, pageParam.after + size)
            : 350;
      const start =
        pageParam?.after !== undefined ? pageParam.after + 1 : Math.max(1, end - size + 1);
      requested.push(start);
      return { start, end };
    },
    getPreviousPageParam: (page) => (page.start > 1 ? { before: page.start } : undefined),
    getNextPageParam: (page) => (page.end < 350 ? { after: page.end } : undefined),
  });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await observer.refetch();
    let direction: MessagePreloadDirection | null = null;
    const settle = async () => {
      // Hundreds of task edits fold into one row: both edges remain near,
      // including after an opposite page has been evicted by maxPages.
      const edge = messagePreloadEdge(true, true, direction);
      if (edge) direction = edge;
      const result = observer.getCurrentResult();
      if (edge === "older" && result.hasPreviousPage) await observer.fetchPreviousPage();
      if (edge === "newer" && result.hasNextPage) await observer.fetchNextPage();
    };
    for (let pass = 0; pass < 20; pass++) await settle();
    expect(requested).toEqual([251, 151, 51, 1]);
    expect(observer.getCurrentResult().data?.pages.map((page) => [page.start, page.end])).toEqual([
      [1, 50],
      [51, 150],
    ]);

    direction = "newer"; // Wheel/touch/keyboard intent, not a data-only settle.
    for (let pass = 0; pass < 20; pass++) await settle();
    expect(requested).toEqual([251, 151, 51, 1, 151, 251]);
    expect(observer.getCurrentResult().data?.pages.at(-1)?.end).toBe(350);
  } finally {
    unsubscribe();
    client.clear();
  }
});
