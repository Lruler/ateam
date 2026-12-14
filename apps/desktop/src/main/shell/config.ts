import { existsSync, promises as fs, realpathSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { ServerConfigSchema, type ServerConfig } from "@ateam/shared";
import {
  defaultAppRoot,
  resolveDesktopAppPaths,
  type DesktopAppPaths,
} from "@ateam/shared/app-data-layout";

const PersistedServerConfigSchema = ServerConfigSchema.omit({
  auth_token: true,
  event_ws_allowed_origins: true,
});

export function ateamDir(): string {
  return defaultAppRoot(process.env, homedir);
}

export function desktopAppPaths(): DesktopAppPaths {
  return resolveDesktopAppPaths(ateamDir());
}

function directoryIdentity(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

export function electronUserDataPath(
  appData: string,
  appName: "Ateam" | "Ateam-remote-server",
  dataRoot = ateamDir(),
): string {
  const nested = resolveDesktopAppPaths(dataRoot).desktop.electronUserData;
  // Electron takes its single-instance lock in userData. An explicit path to
  // the default data root must use the same profile as a normal launch.
  if (directoryIdentity(dataRoot) !== directoryIdentity(defaultAppRoot({}))) return nested;

  const current = join(appData, appName);
  if (existsSync(current)) return current;
  // Profiles created before the rename keep working until the desktop migrates them.
  const legacyNames =
    appName === "Ateam" ? ["Done", "Maestro"] : ["Done-remote-server", "Maestro-remote-server"];
  for (const legacy of legacyNames) {
    const path = join(appData, legacy);
    if (existsSync(path)) return path;
  }
  return existsSync(nested) ? nested : current;
}

/** Move an Electron profile named under a former product name to the Ateam name.
 *  Returns true when the directory moved, which means the running process is now
 *  holding a path that no longer exists and must relaunch. */
export function migrateLegacyElectronProfile(
  appData: string,
  appName: "Ateam" | "Ateam-remote-server",
): boolean {
  const target = join(appData, appName);
  if (existsSync(target)) return false;
  const legacyNames =
    appName === "Ateam" ? ["Done", "Maestro"] : ["Done-remote-server", "Maestro-remote-server"];
  for (const legacy of legacyNames) {
    const path = join(appData, legacy);
    if (!existsSync(path)) continue;
    renameSync(path, target);
    return true;
  }
  return false;
}

export async function loadOrCreateServerConfig(): Promise<ServerConfig> {
  const filepath = desktopAppPaths().embeddedServer.serverConfig;

  try {
    const raw = await fs.readFile(filepath, "utf8");
    const parsed = ServerConfigSchema.parse(JSON.parse(raw));
    return parsed;
  } catch {
    const fresh: ServerConfig = {
      mode: "embedded",
      url: "http://127.0.0.1:0",
      refresh_token: null,
      child_sessions: {
        max_concurrent_per_parent: null,
        spawn_cooldown_seconds: null,
        max_depth: 1,
      },
    };
    await writeServerConfig(fresh);
    return fresh;
  }
}

export async function writeServerConfig(config: ServerConfig): Promise<void> {
  const paths = desktopAppPaths();
  await fs.mkdir(dirname(paths.embeddedServer.serverConfig), { recursive: true });
  const persisted = PersistedServerConfigSchema.parse(config);
  const destination = paths.embeddedServer.serverConfig;
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(persisted, null, 2), { mode: 0o600 });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** Clear transient endpoint availability while retaining durable user configuration. */
export async function invalidateEmbeddedServerUrl(snapshot?: ServerConfig): Promise<void> {
  const config = snapshot ?? (await loadOrCreateServerConfig());
  await writeServerConfig({ ...config, url: "http://127.0.0.1:0" });
}

export function databasePath(): string {
  return desktopAppPaths().embeddedServer.database;
}
