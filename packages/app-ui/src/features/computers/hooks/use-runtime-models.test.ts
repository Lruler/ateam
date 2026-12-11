import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { runtimeModelsKey, runtimeModelsQueryOptions } from "./use-runtime-models";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));
const clients: QueryClient[] = [];
function client() {
  const value = new QueryClient();
  clients.push(value);
  return value;
}
afterEach(() => {
  clients.splice(0).forEach((item) => item.clear());
  vi.resetAllMocks();
});
describe.each(["trae", "claude"] as const)("%s host-scoped model queries", (runtime) => {
  const response = (name: string) => ({ runtime, models: [name], detected_at: 1 });
  it("loads from the selected computer and refreshes the same cache with force", async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(response("Seed-Evolving"))
      .mockResolvedValueOnce(response("new-model"));
    const qc = client();
    const options = runtimeModelsQueryOptions("host-remote", runtime);
    await qc.fetchQuery(options);
    await qc.fetchQuery(options);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenLastCalledWith(
      `/api/hosts/host-remote/runtime-models?runtime=${runtime}`,
    );
    await qc.fetchQuery({
      ...runtimeModelsQueryOptions("host-remote", runtime, true),
      staleTime: 0,
    });
    expect(api).toHaveBeenLastCalledWith(
      `/api/hosts/host-remote/runtime-models?runtime=${runtime}&force=1`,
    );
    expect(qc.getQueryData(runtimeModelsKey("host-remote", runtime))).toEqual(
      response("new-model"),
    );
  });

  it("does not show the previous computer's late answer after switching computers", async () => {
    let finishFirst!: (value: unknown) => void;
    vi.mocked(api).mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
    );
    vi.mocked(api).mockResolvedValueOnce(response("host-B-model"));
    const qc = client();
    const observer = new QueryObserver(qc, runtimeModelsQueryOptions("host-A", runtime));
    const unsubscribe = observer.subscribe(() => {});
    const first = qc.fetchQuery(runtimeModelsQueryOptions("host-A", runtime));
    observer.setOptions(runtimeModelsQueryOptions("host-B", runtime));
    await qc.fetchQuery(runtimeModelsQueryOptions("host-B", runtime));
    finishFirst(response("host-A-model"));
    await first;
    expect(observer.getCurrentResult().data).toEqual(response("host-B-model"));
    expect(qc.getQueryData(runtimeModelsKey("host-A", runtime))).toEqual(response("host-A-model"));
    expect(runtimeModelsKey("host-A", "codex")).not.toEqual(runtimeModelsKey("host-A", runtime));
    unsubscribe();
  });

  it("retains previous suggestions on refresh failure and exposes the failure", async () => {
    vi.mocked(api).mockResolvedValueOnce(response("saved-model"));
    const qc = client();
    await qc.fetchQuery(runtimeModelsQueryOptions("host-A", runtime));
    vi.mocked(api).mockRejectedValueOnce(new Error("old daemon"));
    await expect(
      qc.fetchQuery({ ...runtimeModelsQueryOptions("host-A", runtime, true), staleTime: 0 }),
    ).rejects.toThrow();
    expect(qc.getQueryData(runtimeModelsKey("host-A", runtime))).toEqual(response("saved-model"));
    expect(qc.getQueryState(runtimeModelsKey("host-A", runtime))?.status).toBe("error");
  });

  it("rejects a response for another runtime instead of offering those models", async () => {
    vi.mocked(api).mockResolvedValueOnce({
      runtime: runtime === "claude" ? "trae" : "claude",
      models: ["wrong-model"],
      detected_at: 1,
    });
    const qc = client();
    await expect(qc.fetchQuery(runtimeModelsQueryOptions("host-A", runtime))).rejects.toThrow();
    expect(qc.getQueryData(runtimeModelsKey("host-A", runtime))).toBeUndefined();
  });
});
