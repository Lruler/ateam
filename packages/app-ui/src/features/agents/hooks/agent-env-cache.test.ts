import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import type { AgentEnvResponse } from "@silverhand/shared";
import { api } from "@/lib/api";
import { agentEnvQueryOptions, updateAgentEnvMutationOptions } from "./hooks";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

const options = agentEnvQueryOptions("agent-A", true);
const vars = (value: string) => [{ name: "REGION", value }];
type Complete = (response: AgentEnvResponse) => void;
let client: QueryClient;
let reads: Complete[];
let writes: Complete[];

beforeEach(() => {
  reads = [];
  writes = [];
  client = new QueryClient();
  vi.mocked(api)
    .mockReset()
    .mockImplementation(
      (_path, init) =>
        new Promise((resolve) => {
          (init?.method === "PUT" ? writes : reads).push(resolve);
        }),
    );
});

afterEach(() => client.clear());

function save(value: string) {
  const mutation = new MutationObserver(client, updateAgentEnvMutationOptions(client, "agent-A"));
  return mutation.mutate(vars(value));
}

describe("private agent environment cache", () => {
  it("replaces an unfinished first GET with an independent read after saving", async () => {
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    const saving = save("new");
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    writes[0]!({ env_vars: vars("new") });
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!({ env_vars: vars("new") });
    await saving;
    reads[0]!({ env_vars: vars("old") });
    await Promise.resolve();
    expect(observer.getCurrentResult().data).toEqual(vars("new"));
    unsubscribe();
  });

  it("keeps the last committed values across out-of-order PUT and GET responses", async () => {
    client.setQueryData(options.queryKey, vars("initial"));
    const observer = new QueryObserver(client, { ...options, staleTime: Infinity });
    const unsubscribe = observer.subscribe(() => {});
    const first = save("first");
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    const second = save("second");
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    // The server committed first, then second. Its second response arrives first.
    writes[1]!({ env_vars: vars("second") });
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    writes[0]!({ env_vars: vars("first") });
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!({ env_vars: vars("second") });
    await Promise.all([first, second]);
    reads[0]!({ env_vars: vars("older read") });
    await Promise.resolve();
    expect(observer.getCurrentResult().data).toEqual(vars("second"));
    unsubscribe();
  });

  it("ignores an old session's PUT after its query key is reused by the next session", async () => {
    const previous = new QueryObserver(client, options);
    const leavePrevious = previous.subscribe(() => {});
    const saving = save("previous private");
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    leavePrevious();
    client.clear();
    const current = new QueryObserver(client, options);
    const leaveCurrent = current.subscribe(() => {});
    writes[0]!({ env_vars: vars("previous private") });
    await saving;
    // The old write must not start or cancel a read under the new identity.
    expect(reads).toHaveLength(2);
    expect(current.getCurrentResult().data).toBeUndefined();
    reads[0]!({ env_vars: vars("old session") });
    reads[1]!({ env_vars: vars("current session") });
    await vi.waitFor(() =>
      expect(current.getCurrentResult().data).toEqual(vars("current session")),
    );
    leaveCurrent();
  });
});
