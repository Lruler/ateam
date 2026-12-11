import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";
import { sendAgentCreateRequest, type AgentCreateRequest } from "./hooks";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

const request: AgentCreateRequest = {
  input: { name: "agent-generated", display_name: "Fe 前", runtime: "claude" },
  idempotencyKey: "same-creation-intent",
};
const result = { agent: { id: "created-agent", display_name: "Fe 前" } };
const mockedApi = vi.mocked(api);

beforeEach(() => mockedApi.mockReset());

describe("agent creation HTTP replay", () => {
  it("reuses the original body and key when the first response is lost", async () => {
    mockedApi.mockRejectedValueOnce(new ApiError(0, "unreachable", "", "backend_unreachable"));
    await expect(sendAgentCreateRequest(request)).rejects.toBeInstanceOf(ApiError);
    mockedApi.mockResolvedValueOnce(result);
    await expect(sendAgentCreateRequest(request)).resolves.toEqual(result);
    expect(mockedApi.mock.calls[0]).toEqual(mockedApi.mock.calls[1]);
    expect(mockedApi.mock.calls[1]).toEqual([
      "/api/agents/named",
      {
        method: "POST",
        body: JSON.stringify(request.input),
        headers: { "Idempotency-Key": request.idempotencyKey },
      },
    ]);
  });

  it("uses the explicit retry command only for a known failed reservation", async () => {
    mockedApi
      .mockRejectedValueOnce(
        new ApiError(409, "Conflict", '{"code":"materialization_previously_failed"}'),
      )
      .mockResolvedValueOnce(result);
    await expect(sendAgentCreateRequest(request)).resolves.toEqual(result);
    expect(mockedApi.mock.calls.map(([path]) => path)).toEqual([
      "/api/agents/named",
      "/api/agents/named?retry=true",
    ]);
    expect(mockedApi.mock.calls[0]![1]).toEqual(mockedApi.mock.calls[1]![1]);
  });

  it("keeps handle-only creation on the original endpoint", async () => {
    mockedApi.mockResolvedValueOnce(result);
    await sendAgentCreateRequest({
      input: { name: "alice", runtime: "claude" },
      idempotencyKey: "handle-only",
    });
    expect(mockedApi.mock.calls[0]![0]).toBe("/api/agents");
  });

  it("does not silently fall back to an older server's create route", async () => {
    mockedApi.mockRejectedValueOnce(new ApiError(404, "Not Found", ""));
    await expect(sendAgentCreateRequest(request)).rejects.toBeInstanceOf(ApiError);
    expect(mockedApi).toHaveBeenCalledTimes(1);
    expect(mockedApi.mock.calls[0]![0]).toBe("/api/agents/named");
  });
});
