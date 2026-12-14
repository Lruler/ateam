import type { EgoBrowserSetupResult } from "@ateam/client";
import { runEgoBrowserSetup } from "@ateam/host/ego-browser-setup";
import type { GuardedIpcRegistrar } from "./guarded-ipc.js";

/** Only the authenticated desktop renderer can manage the computer's browser. */
export function registerEgoBrowserSetupIpc(
  ipc: GuardedIpcRegistrar,
  dataRoot: string,
  hasSession: () => boolean,
): void {
  ipc.handle("ego-browser:setup", (_event, action: unknown): Promise<EgoBrowserSetupResult> => {
    if (!hasSession()) throw new Error("Ateam sign-in is required to manage Browser Use.");
    return runEgoBrowserSetup(dataRoot, action);
  });
}
