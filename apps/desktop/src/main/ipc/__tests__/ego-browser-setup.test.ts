import { describe, expect, it, vi } from "vitest";
import type { GuardedIpcRegistrar } from "../guarded-ipc.js";
import { registerEgoBrowserSetupIpc } from "../ego-browser-setup.js";

const { runEgoBrowserSetup } = vi.hoisted(() => ({ runEgoBrowserSetup: vi.fn() }));
vi.mock("@silverhand/host/ego-browser-setup", () => ({ runEgoBrowserSetup }));

function register(hasSession: () => boolean) {
  const handle = vi.fn();
  const ipc: GuardedIpcRegistrar = { handle, on: vi.fn() };
  registerEgoBrowserSetupIpc(ipc, "/test/mac-data", hasSession);
  expect(handle).toHaveBeenCalledOnce();
  const [channel, callback] = handle.mock.calls[0]!;
  expect(channel).toBe("ego-browser:setup");
  return (action: unknown) => callback(null, action);
}

describe("desktop Ego Lite setup IPC", () => {
  it("requires a signed-in Ateam desktop session before dispatching setup", () => {
    runEgoBrowserSetup.mockClear();
    const invoke = register(() => false);
    expect(() => invoke({ type: "prepare" })).toThrow("sign-in is required");
    expect(runEgoBrowserSetup).not.toHaveBeenCalled();
  });

  it("uses the desktop's trusted data root for profile import", async () => {
    const result = {
      supported: true,
      installed: true,
      defaultBrowser: "ego",
      enabled: false,
      profileId: null,
    };
    runEgoBrowserSetup.mockResolvedValue(result);
    const invoke = register(() => true);
    const action = { type: "import", profileId: "Profile 2" };
    await expect(invoke(action)).resolves.toBe(result);
    expect(runEgoBrowserSetup).toHaveBeenCalledWith("/test/mac-data", action);
  });
});
