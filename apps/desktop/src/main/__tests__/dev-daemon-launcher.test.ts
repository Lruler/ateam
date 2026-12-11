import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { desktopDaemonLauncher } from "../local-host/daemon-launcher.js";

const repo = resolve(__dirname, "../../../../..");

describe("Desktop daemon launcher", () => {
  it("uses the Done process name and builds the dev package before Desktop starts", () => {
    expect(
      desktopDaemonLauncher({
        isPackaged: true,
        appPath: "/app",
        resourcesPath: "/Resources",
        execPath: "/Electron",
      }),
    ).toEqual({
      command: "/Electron",
      args: ["/Resources/done-daemon/daemon.mjs"],
      argv0: "done-daemon",
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    expect(
      desktopDaemonLauncher({
        isPackaged: false,
        appPath: "/repo/apps/desktop",
        resourcesPath: "/unused",
        execPath: "/Electron",
      }),
    ).toEqual({
      command: "/Electron",
      args: ["/repo/packages/silverhand-daemon/dist/daemon.js"],
      argv0: "done-daemon",
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    const script = readFileSync(join(repo, "scripts/dev.sh"), "utf8");
    expect(script.indexOf("pnpm --filter maestro-daemon build")).toBeGreaterThan(-1);
    expect(script.indexOf("pnpm --filter maestro-daemon build")).toBeLessThan(
      script.indexOf("exec pnpm"),
    );
  });
});
