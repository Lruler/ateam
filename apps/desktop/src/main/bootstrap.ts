import { app, dialog } from "electron";
import { homedir } from "node:os";
import { defaultAppRoot } from "@ateam/shared/app-data-layout";
import { DESKTOP_REMOTE_ONLY } from "../build-flags.js";
import { electronUserDataPath } from "./shell/config.js";

/**
 * Process entry. Runs before `index.ts` so the single-instance lock is taken in
 * the profile this launch will actually use. `index.ts` owns everything after
 * startup.
 */
async function main(): Promise<void> {
  const appName = DESKTOP_REMOTE_ONLY ? "Ateam-remote-server" : "Ateam";
  const appData = app.getPath("appData");
  const dataRoot = defaultAppRoot(process.env, homedir);
  const userData = electronUserDataPath(appData, appName, dataRoot);
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);

  // Exactly one desktop instance may own the local daemon and embedded data at
  // a time. A second instance exits immediately; the first keeps working.
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }

  await import("./index.js");
}

main().catch((error) => {
  dialog.showErrorBox("Ateam could not start", String(error));
  app.exit(1);
});
