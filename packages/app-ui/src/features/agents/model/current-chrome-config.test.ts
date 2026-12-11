import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setCurrentChromeMcpEnabled } from "@silverhand/shared";
import { updateCurrentChromeConfig } from "./current-chrome-config";

vi.mock("@/lib/api", () => ({ api: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

describe("current Chrome configuration writes", () => {
  it("merges a fresh host read, writes raw MCP JSON, and confirms an independent readback", async () => {
    const other = { command: "other-tool", env: { TOKEN: "preserve-me" } };
    let written = "";
    vi.mocked(api).mockImplementation(async (_path, init) => {
      if (init?.method === "POST") {
        written = init.body as string;
        return { ok: true, bytes_written: written.length };
      }
      if (!written) return { raw: JSON.stringify({ mcpServers: { other } }) };
      // The independent reader can format and reorder keys without changing content.
      const parsed = JSON.parse(written);
      return {
        raw: JSON.stringify({
          mcpServers: { current_chrome: parsed.mcpServers.current_chrome, other },
        }),
      };
    });

    const confirmed = await updateCurrentChromeConfig("agent-one", true);
    expect(api).toHaveBeenCalledTimes(3);
    expect(api).toHaveBeenNthCalledWith(1, "/api/agents/agent-one/profile/mcp");
    expect(api).toHaveBeenNthCalledWith(2, "/api/agents/agent-one/profile/mcp", {
      method: "POST",
      body: written,
    });
    expect(api).toHaveBeenNthCalledWith(3, "/api/agents/agent-one/profile/mcp");
    expect(JSON.parse(confirmed).mcpServers.other).toEqual(other);
    expect(JSON.parse(confirmed).mcpServers.current_chrome.args).toContain("--autoConnect");
  });

  it.each([
    "{broken json",
    JSON.stringify({ mcpServers: { current_chrome: { command: "user-custom-tool" } } }),
  ])("does not overwrite an invalid or conflicting fresh config", async (raw) => {
    vi.mocked(api).mockResolvedValueOnce({ raw });
    await expect(updateCurrentChromeConfig("agent-one", true)).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("does not claim success from the write receipt if the independent readback differs", async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ raw: null })
      .mockResolvedValueOnce({ ok: true, bytes_written: 1 })
      .mockResolvedValueOnce({ raw: '{"mcpServers":{}}' });
    await expect(updateCurrentChromeConfig("agent-one", true)).rejects.toMatchObject({
      code: "unconfirmed",
    });
  });

  it("stops on a rejected write without assuming configuration changed", async () => {
    vi.mocked(api).mockResolvedValueOnce({ raw: null }).mockRejectedValueOnce(new Error("403"));
    await expect(updateCurrentChromeConfig("agent-one", true)).rejects.toThrow("403");
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("disables only the managed Chrome preset and confirms the remaining servers", async () => {
    const other = { command: "other-tool" };
    let stored = setCurrentChromeMcpEnabled(JSON.stringify({ mcpServers: { other } }), true);
    vi.mocked(api).mockImplementation(async (_path, init) => {
      if (init?.method === "POST") {
        stored = init.body as string;
        return { ok: true, bytes_written: stored.length };
      }
      return { raw: stored };
    });
    const result = await updateCurrentChromeConfig("agent-one", false);
    expect(JSON.parse(result)).toEqual({ mcpServers: { other } });
    expect(api).toHaveBeenCalledTimes(3);
  });
});
