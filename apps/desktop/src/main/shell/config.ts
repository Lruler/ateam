import { existsSync, promises as fs, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { ServerConfigSchema, type ServerConfig } from "@silverhand/shared";
import {
  defaultAppRoot,
  resolveDesktopAppPaths,
  type DesktopAppPaths,
} from "@silverhand/shared/app-data-layout";

const PersistedServerConfigSchema = ServerConfigSchema.omit({
  auth_token: true,
  event_ws_allowed_origins: true,
});

export function silverhandDir(): string {
  return defaultAppRoot(process.env, homedir);
}

export function desktopAppPaths(): DesktopAppPaths {
  return resolveDesktopAppPaths(silverhandDir());
}

function directoryIdentity(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

export function electronUserDataPath(
  appData: string,
  appName: "Done" | "Done-remote-server",
  dataRoot = silverhandDir(),
): string {
  const nested = resolveDesktopAppPaths(dataRoot).desktop.electronUserData;
  // Electron takes its single-instance lock in userData. An explicit path to
  // the default data root must use the same profile as a normal launch.
  if (directoryIdentity(dataRoot) !== directoryIdentity(defaultAppRoot({}))) return nested;

  // These names identify the existing Electron profiles across branding updates.
  const current = join(appData, appName);
  const legacy = join(appData, appName === "Done" ? "Maestro" : "Maestro-remote-server");
  if (existsSync(current)) return current;
  if (existsSync(legacy)) return legacy;
  return existsSync(nested) ? nested : current;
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
