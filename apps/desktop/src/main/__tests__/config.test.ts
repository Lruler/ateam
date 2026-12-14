import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultAppRoot, resolveDesktopAppPaths } from "@ateam/shared/app-data-layout";
import {
  electronUserDataPath,
  loadOrCreateServerConfig,
  ateamDir,
  writeServerConfig,
  migrateLegacyElectronProfile,
} from "../shell/config.js";

const fixtureParent = process.env.ATEAM_DATA_DIR;
if (!fixtureParent) throw new Error("config tests require an isolated ATEAM_DATA_DIR");

describe("desktop config storage", () => {
  let root: string;
  beforeEach(() => {
    mkdirSync(fixtureParent, { recursive: true });
    root = mkdtempSync(join(fixtureParent, "config-"));
    vi.stubEnv("ATEAM_DATA_DIR", root);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("creates new embedded config without retired credentials", async () => {
    const config = await loadOrCreateServerConfig();
    expect(config.auth_token).toBeUndefined();
    const raw = JSON.parse(
      readFileSync(resolveDesktopAppPaths(root).embeddedServer.serverConfig, "utf8"),
    );
    expect(raw).not.toHaveProperty("auth_token");
    expect(raw).toMatchObject({ mode: "embedded", url: "http://127.0.0.1:0", refresh_token: null });
  });

  it("reads legacy fields but strips retired credentials and generated origins on rewrite", async () => {
    const path = resolveDesktopAppPaths(root).embeddedServer.serverConfig;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({
        mode: "embedded",
        url: "http://127.0.0.1:4321",
        auth_token: "a".repeat(32),
        refresh_token: null,
        event_ws_allowed_origins: ["http://127.0.0.1:1111"],
        child_sessions: {
          max_concurrent_per_parent: null,
          spawn_cooldown_seconds: null,
          max_depth: 1,
        },
      }),
      { mode: 0o600 },
    );
    const config = await loadOrCreateServerConfig();
    expect(config.auth_token).toBe("a".repeat(32));
    expect(config.event_ws_allowed_origins).toEqual(["http://127.0.0.1:1111"]);
    await writeServerConfig(config);
    const raw = JSON.parse(readFileSync(path, "utf8"));
    expect(raw).not.toHaveProperty("auth_token");
    expect(raw).not.toHaveProperty("event_ws_allowed_origins");
    expect(raw).toMatchObject({
      mode: "embedded",
      url: "http://127.0.0.1:4321",
      refresh_token: null,
      child_sessions: { max_depth: 1 },
    });
  });

  it("places Electron userData beneath the configured root", () => {
    expect(electronUserDataPath(fixtureParent, "Ateam")).toBe(
      join(root, "desktop", "electron-user-data"),
    );
  });
});

describe("Desktop root and Electron redirect policy", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([undefined, "", "   ", "/x/y", " /x/y "])(
    "handles ATEAM_DATA_DIR=%s",
    (value) => {
      vi.stubEnv("ATEAM_DATA_DIR", value);
      vi.stubEnv("SILVERHAND_DIR", undefined);
      const configured = value !== undefined && value.trim() !== "";
      const defaultRoot = defaultAppRoot({});
      expect(ateamDir()).toBe(configured ? "/x/y" : defaultRoot);
      const defaultNested = resolveDesktopAppPaths(defaultRoot).desktop.electronUserData;
      expect(electronUserDataPath(fixtureParent, "Ateam")).toBe(
        configured
          ? join("/x/y", "desktop", "electron-user-data")
          : (existsSync(defaultNested) ? defaultNested : join(fixtureParent, "Ateam")),
      );
    },
  );

  it("reuses the same Electron profile with the default data root or an equivalent override", () => {
    vi.stubEnv("ATEAM_DATA_DIR", undefined);
    vi.stubEnv("SILVERHAND_DIR", undefined);
    const appData = mkdtempSync(join(fixtureParent, "app-data-"));
    try {
      mkdirSync(join(appData, "Ateam"));
      mkdirSync(join(appData, "Ateam-remote-server"));
      expect(electronUserDataPath(appData, "Ateam")).toBe(join(appData, "Ateam"));
      expect(electronUserDataPath(appData, "Ateam-remote-server")).toBe(
        join(appData, "Ateam-remote-server"),
      );
      vi.stubEnv("ATEAM_DATA_DIR", `${defaultAppRoot({})}/.`);
      expect(electronUserDataPath(appData, "Ateam")).toBe(join(appData, "Ateam"));
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  });

  it("falls back to a profile named under a former product name until it is migrated", () => {
    vi.stubEnv("ATEAM_DATA_DIR", undefined);
    vi.stubEnv("SILVERHAND_DIR", undefined);
    const appData = mkdtempSync(join(fixtureParent, "app-data-"));
    try {
      mkdirSync(join(appData, "Done"));
      mkdirSync(join(appData, "Maestro-remote-server"));
      expect(electronUserDataPath(appData, "Ateam")).toBe(join(appData, "Done"));
      expect(electronUserDataPath(appData, "Ateam-remote-server")).toBe(
        join(appData, "Maestro-remote-server"),
      );
      mkdirSync(join(appData, "Ateam"));
      expect(electronUserDataPath(appData, "Ateam")).toBe(join(appData, "Ateam"));
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  });
});

describe("legacy Electron profile migration", () => {
  it("moves a profile named under a former product name exactly once", () => {
    const appData = mkdtempSync(join(tmpdir(), "ateam-profile-"));
    try {
      mkdirSync(join(appData, "Done"));
      expect(migrateLegacyElectronProfile(appData, "Ateam")).toBe(true);
      expect(existsSync(join(appData, "Ateam"))).toBe(true);
      expect(existsSync(join(appData, "Done"))).toBe(false);
      expect(migrateLegacyElectronProfile(appData, "Ateam")).toBe(false);
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  });

  it("leaves an existing Ateam profile and a missing legacy profile in place", () => {
    const appData = mkdtempSync(join(tmpdir(), "ateam-profile-"));
    try {
      mkdirSync(join(appData, "Ateam"));
      mkdirSync(join(appData, "Maestro"));
      expect(migrateLegacyElectronProfile(appData, "Ateam")).toBe(false);
      expect(existsSync(join(appData, "Maestro"))).toBe(true);

      expect(migrateLegacyElectronProfile(appData, "Ateam-remote-server")).toBe(false);
    } finally {
      rmSync(appData, { recursive: true, force: true });
    }
  });
});
