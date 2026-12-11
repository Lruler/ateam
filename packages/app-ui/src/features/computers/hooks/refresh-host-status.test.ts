import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { HostStatusResponse } from "@silverhand/shared";
import { hostStatusKey, hostStatusQueryOptions, hostStatusRefreshMutationOptions } from "./hooks";

const http = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: http.api,
}));

afterEach(() => http.api.mockReset());

const status = (lastSeen: number): HostStatusResponse => ({
  host_id: "host-1",
  availability: "disconnected",
  last_seen_at: lastSeen,
  agents: [],
});

it("uses GET to revalidate after a delayed POST instead of overwriting newer shared state", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let answerPost!: (value: HostStatusResponse) => void;
  const post = new Promise<HostStatusResponse>((resolve) => {
    answerPost = resolve;
  });
  const newest = status(3);
  http.api.mockImplementation((_path, options) => (options?.method === "POST" ? post : newest));
  const key = hostStatusKey("host-1");
  client.setQueryData(key, status(1));
  const observer = new QueryObserver(client, hostStatusQueryOptions("host-1"));
  const unsubscribe = observer.subscribe(() => {});
  try {
    const mutation = new MutationObserver(
      client,
      hostStatusRefreshMutationOptions(client, "host-1"),
    );
    const pending = mutation.mutate();
    await vi.waitFor(() => expect(http.api).toHaveBeenCalledTimes(1));
    client.setQueryData(key, status(2)); // A newer event-driven GET landed.
    answerPost(status(1));
    await pending;
    expect(client.getQueryData(key)).toEqual(newest);
    expect(http.api.mock.calls.filter(([, options]) => options?.method !== "POST")).toHaveLength(1);
  } finally {
    unsubscribe();
    client.clear();
  }
});

it("keeps a failed probe out of the shared status cache", async () => {
  const client = new QueryClient();
  const cached = status(2);
  client.setQueryData(hostStatusKey("host-1"), cached);
  http.api.mockResolvedValue({
    host_id: "host-1",
    availability: "unreachable",
    reason: "timeout",
    agents: [],
  });
  try {
    const mutation = new MutationObserver(
      client,
      hostStatusRefreshMutationOptions(client, "host-1"),
    );
    await expect(mutation.mutate()).rejects.toThrow("Host status refresh failed");
    expect(client.getQueryData(hostStatusKey("host-1"))).toEqual(cached);
  } finally {
    client.clear();
  }
});

it("supersedes a pending initial GET when the probe finishes first", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let answerInitial!: (value: HostStatusResponse) => void;
  const initial = new Promise<HostStatusResponse>((resolve) => {
    answerInitial = resolve;
  });
  let reads = 0;
  const newest = status(2);
  http.api.mockImplementation((_path, options) => {
    if (options?.method === "POST") return Promise.resolve(newest);
    return ++reads === 1 ? initial : Promise.resolve(newest);
  });
  const observer = new QueryObserver(client, hostStatusQueryOptions("host-1"));
  const unsubscribe = observer.subscribe(() => {});
  try {
    const mutation = new MutationObserver(
      client,
      hostStatusRefreshMutationOptions(client, "host-1"),
    );
    const pending = mutation.mutate();
    await vi.waitFor(() =>
      expect(http.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(true),
    );
    answerInitial(status(1));
    await pending;
    expect(client.getQueryData(hostStatusKey("host-1"))).toEqual(newest);
    expect(reads).toBe(2);
  } finally {
    unsubscribe();
    client.clear();
  }
});
