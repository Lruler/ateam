import { app, dialog } from "electron";
import { homedir } from "node:os";
import {
  ATEAM_DATA_DIR_ENV,
  defaultAppRoot,
  migrateLegacyAppRoot,
} from "@ateam/shared/app-data-layout";
import { DESKTOP_REMOTE_ONLY } from "../build-flags.js";
import { electronUserDataPath, migrateLegacyElectronProfile } from "./shell/config.js";

/**
 * Process entry. Runs before `index.ts` so the single-instance lock is taken in
 * the profile this launch will actually use, and so a data root or Electron
 * profile written under a former product name is moved to the Ateam location
 * exactly once. `index.ts` owns everything after startup.
 *
 * A failed move must never cost the user their data or their window: the
 * error is reported and the app continues from the location it already has.
 */
async function main(): Promise<void> {
  const appName = DESKTOP_REMOTE_ONLY ? "Ateam-remote-server" : "Ateam";
  const appData = app.getPath("appData");
  let dataRoot = defaultAppRoot(process.env, homedir);
  let userData = electronUserDataPath(appData, appName, dataRoot);
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);

  // Exactly one desktop instance may own the local daemon and embedded data at
  // a time. A second instance exits immediately; the first keeps working.
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }

  // Development runs keep the data root and profile they already have; only a
  // packaged app moves user data written under a former product name.
  if (app.isPackaged) {
    try {
      const migratedRoot = migrateLegacyAppRoot(dataRoot, homedir);
      if (migratedRoot !== null) {
        process.env[ATEAM_DATA_DIR_ENV] = migratedRoot;
        dataRoot = migratedRoot;
        // A profile kept inside the data root moved with it, so the paths this
        // process already opened must follow and the lock must move with them.
        const migratedUserData = electronUserDataPath(appData, appName, dataRoot);
        if (migratedUserData !== userData) {
          app.releaseSingleInstanceLock();
          userData = migratedUserData;
          app.setPath("userData", userData);
          app.setPath("sessionData", userData);
          if (!app.requestSingleInstanceLock()) {
            app.exit(0);
            return;
          }
        }
      }

      // The profile rename moves the directory this process already has open, so
      // the handoff to the new path happens through a relaunch. The lock is
      // released first so the relaunched process can take it immediately.
      if (migrateLegacyElectronProfile(appData, appName)) {
        app.releaseSingleInstanceLock();
        app.relaunch();
        app.exit(0);
        return;
      }
    } catch (error) {
      dialog.showErrorBox(
        "Ateam could not move your existing data",
        `${String(error)}\n\nAteam will start from the data location it already uses.`,
      );
    }
  }

  await import("./index.js");
}

main().catch((error) => {
  dialog.showErrorBox("Ateam could not start", String(error));
  app.exit(1);
});
