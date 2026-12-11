import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { agentAvailabilityQueryOptions, invalidateAgentAvailability } from "./hooks";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

let client: QueryClient;

beforeEach(() => {
  vi.mocked(api).mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => client.clear());

describe("availability events racing with HTTP reads", () => {
  it("discards an initial online read that was issued before the disconnect event", async () => {
    let finishOldRead!: (value: { availability: string }) => void;
    const oldRead = new Promise<{ availability: string }>((resolve) => {
      finishOldRead = resolve;
    });
    vi.mocked(api).mockReturnValueOnce(oldRead).mockResolvedValue({ availability: "offline" });
    const observer = new QueryObserver(client, agentAvailabilityQueryOptions(client, "a1"));
    const unsubscribe = observer.subscribe(() => {});

    const invalidation = invalidateAgentAvailability(client, "a1");
    finishOldRead({ availability: "online" });
    await invalidation;

    expect(api).toHaveBeenCalledTimes(2);
    expect(observer.getCurrentResult()).toMatchObject({ data: "offline", isStale: false });
    unsubscribe();
  });

  it("refreshes again when another event arrives during the replacement read", async () => {
    const pendingReads: Array<(value: { availability: string }) => void> = [];
    vi.mocked(api).mockImplementation(() => new Promise((resolve) => pendingReads.push(resolve)));
    const observer = new QueryObserver(client, agentAvailabilityQueryOptions(client, "a1"));
    const unsubscribe = observer.subscribe(() => {});
    const first = invalidateAgentAvailability(client, "a1");
    await vi.waitFor(() => expect(pendingReads).toHaveLength(2));
    const second = invalidateAgentAvailability(client, "a1");
    await vi.waitFor(() => expect(pendingReads).toHaveLength(3));
    pendingReads[2]!({ availability: "offline" });
    await Promise.all([first, second]);
    // Older reads may still finish at the transport boundary, after cancellation.
    pendingReads[1]!({ availability: "online" });
    pendingReads[0]!({ availability: "online" });
    await Promise.resolve();

    expect(observer.getCurrentResult()).toMatchObject({ data: "offline", isStale: false });
    unsubscribe();
  });
});
