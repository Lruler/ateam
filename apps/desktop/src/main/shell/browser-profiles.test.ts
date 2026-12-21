import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkProfiles } from "./browser-profiles";
import { BrowserProfileActionSchema } from "@ateam/shared";

describe("AI browser work profiles", () => {
  it("stages cookie imports without changing profiles and keeps failed attempts retryable", () => {
    const root = mkdtempSync(join(tmpdir(), "profile-cookie-import-"));
    try {
      mkdirSync(join(root, "Default"));
      writeFileSync(
        join(root, "Local State"),
        JSON.stringify({ profile: { info_cache: { Default: { name: "Work" } } } }),
      );
      const db = new DatabaseSync(join(root, "Default", "Cookies"));
      db.exec(
        "CREATE TABLE cookies(host_key TEXT, is_persistent INTEGER, expires_utc INTEGER); INSERT INTO cookies VALUES('login.example.org',0,0)",
      );
      db.close();
      const store = new WorkProfiles(join(root, "profiles"), "viewer", root);
      const initial = store.setup({ kind: "profiles" });
      const preview = { kind: "preview_import", source: "Default", history: false } as const;
      expect(store.setup(preview).importPreview).not.toHaveProperty("cookieSites");
      const action = {
        kind: "import",
        source: "Default",
        sites: ["https://login.example.org"],
        cookies: true,
      } as const;
      expect(() => store.prepareImport({ ...action, sites: [...action.sites] })).toThrow(
        "unknown_site",
      );
      expect(store.setup({ ...preview, cookies: true }).importPreview?.cookieSites).toEqual([
        "https://login.example.org",
      ]);
      const pending = store.prepareImport({ ...action, sites: [...action.sites] });
      expect(store.setup({ kind: "profiles" })).toEqual(initial);
      expect(() => store.setup({ ...action, sites: [...action.sites] })).toThrow(
        "cookie_import_required",
      );
      // Dropping a failed attempt leaves the preview and the active profile intact.
      const retry = store.prepareImport({
        ...action,
        sites: [...action.sites],
        access: { agentId: "alice", intent: "read", sites: [...action.sites] },
      });
      const imported = retry.commit();
      expect(imported.active).toBe(retry.id);
      expect(imported.profiles?.find((p) => p.id === retry.id)?.permissions).toBe(0);
      store.allow(retry.id, "previous-owner", true);
      expect(store.partition(retry.id)).toBe(retry.partition);
      expect(() => pending.commit()).toThrow("profile_busy");
      expect(() => retry.commit()).toThrow("profile_busy");
      expect(() => store.prepareImport({ ...action, sites: [...action.sites] })).toThrow(
        "preview_expired",
      );
      store.setup({ ...preview, cookies: true });
      const replacement = store.prepareImport({ ...action, sites: [...action.sites] });
      expect(replacement.id).toBe(retry.id);
      replacement.beforeCookieWrite();
      expect(store.granted(["previous-owner"])).toBeUndefined();
      rmSync(join(root, "Default", "Cookies"));
      expect(store.setup({ ...preview, cookies: true }).importPreview?.cookiesUnavailable).toBe(
        true,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("persists exactly the selected profile, isolates servers and viewers, and revokes remembered grants", () => {
    const dir = mkdtempSync(join(tmpdir(), "work-profile-"));
    try {
      const create = (who = "server:user") => new WorkProfiles(dir, who, "unused");
      const store = create();
      const initial = store.setup({ kind: "profiles" }).active!;
      store.allow(initial, "chat:viewer:agent:site", false);
      expect(create().granted(["chat:viewer:agent:site"])).toBeUndefined();
      store.allow(initial, "chat:viewer:agent:site", true);
      expect(create().granted(["chat:viewer:agent:site"])).toBe(initial);
      expect(readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")).not.toContain("chat:viewer");
      const another = create("other:user");
      expect(another.granted(["chat:viewer:agent:site"])).toBeUndefined();
      expect(() => another.partition(initial)).toThrow();
      const next = store.setup({ kind: "create", name: "Test" }).active!;
      expect(store.partition(next)).toMatch(/^persist:/);
      expect(store.partition(next)).not.toBe(store.partition(initial));
      expect(create().granted(["chat:viewer:agent:site"])).toBeUndefined();
      store.setup({ kind: "choose", id: initial });
      expect(create().granted(["chat:viewer:agent:site"])).toBe(initial);
      store.setup({ kind: "revoke", id: initial });
      expect(create().granted(["chat:viewer:agent:site"])).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("previews opt-in history locally and persists only selected HTTPS origins and scoped access", () => {
    const root = mkdtempSync(join(tmpdir(), "chrome-sites-"));
    try {
      const create = (viewer = "server:user") =>
        new WorkProfiles(join(root, "profiles"), viewer, root);
      const store = create();
      const dir = join(root, "Default");
      mkdirSync(dir);
      writeFileSync(
        join(root, "Local State"),
        JSON.stringify({ profile: { info_cache: { Default: { name: "Work" } } } }),
      );
      const portal = "https://portal.example.org";
      const reports = "https://reports.example.net:8443";
      writeFileSync(
        join(dir, "Preferences"),
        JSON.stringify({
          homepage: portal + "/private?key=x",
          session: {
            startup_urls: [portal, "http://bad.example.org", "https://docs.example.org/path"],
          },
        }),
      );
      const db = new DatabaseSync(join(dir, "History"));
      try {
        db.exec(
          "CREATE TABLE urls (url TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER)",
        );
        const add = db.prepare("INSERT INTO urls VALUES (?, ?, 100, ?)");
        for (const url of [
          reports + "/private?secret",
          reports + "/test",
          portal + "/duplicate",
          "file:///secret",
          "https://127.0.0.1/",
          "https://user@bad.example.org/",
          "http://insecure.example.org/",
        ])
          add.run(url, 4, 0);
        add.run("https://unused.example.org", 6, 0);
        add.run("https://hidden.example.org/", 20, 1);
      } finally {
        db.close();
      }
      const preview = { kind: "preview_import", source: "Default", history: true } as const;
      const action = { kind: "import", source: "Default", sites: [portal, reports] } as const;
      const access = { agentId: "alice", intent: "read" as const, sites: [portal, reports] };
      const selected = { ...action, sites: [...action.sites], access };
      expect(() => store.setup(selected)).toThrow("preview_expired");
      expect(store.setup({ ...preview, history: false }).importPreview?.frequent).toEqual([]);
      expect(() => store.setup(selected)).toThrow("unknown_site");
      const scan = store.setup(preview).importPreview!;
      expect(scan).toEqual({
        source: "Default",
        startup: [portal, "https://docs.example.org"],
        bookmarks: [],
        frequent: [reports, "https://unused.example.org"],
      });
      scan.frequent.push("https://forged.example.org");
      expect(() => store.setup({ ...selected, sites: scan.frequent })).toThrow("unknown_site");
      expect(() => store.setup({ ...selected, sites: [portal] })).toThrow("invalid_access");
      const applied = store.setup(selected);
      const id = applied.active!;
      expect(applied.profiles?.at(-1)).toEqual({
        id,
        name: "Work",
        sites: [portal, reports],
        access,
        permissions: 2,
      });
      expect(() => store.setup(selected)).toThrow("preview_expired");
      const req = { agentId: "alice", intent: "read" as const, origin: reports };
      expect(create().granted([], req)).toBe(id);
      expect(create("server:other").granted([], req)).toBeUndefined();
      expect(create().granted([], { ...req, agentId: "bob" })).toBeUndefined();
      expect(
        create().granted([], { ...req, origin: "https://reports.example.net" }),
      ).toBeUndefined();
      expect(create().granted([], { ...req, intent: "interact" })).toBeUndefined();
      expect(create().granted([])).toBeUndefined();
      expect(store.setup(preview).importPreview?.reimport).toBe(true);
      store.allow(id, "individual", true);
      expect(store.setup({ ...selected, sites: [portal], access: undefined }).active).toBe(id);
      expect(create().granted([], req)).toBeUndefined();
      expect(create().granted(["individual"])).toBeUndefined();
      store.setup(preview);
      expect(store.setup({ ...selected, access: { ...access, intent: "interact" } }).active).toBe(
        id,
      );
      expect(create().granted([], { ...req, intent: "interact" })).toBe(id);
      store.setup({ kind: "revoke", id });
      expect(create().granted([], req)).toBeUndefined();
      rmSync(join(dir, "History"));
      symlinkSync(join(dir, "Preferences"), join(dir, "History"));
      expect(store.setup(preview).importPreview?.historyUnavailable).toBe(true);
      const saved = join(root, "profiles");
      for (const file of readdirSync(saved))
        expect(readFileSync(join(saved, file), "utf8")).not.toMatch(
          /secret|private|unused|hidden|docs\.example/,
        );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("imports only the chosen profile and HTTPS bookmark origins, never paths, credentials or permissions", () => {
    const root = mkdtempSync(join(tmpdir(), "bookmark-"));
    try {
      const store = new WorkProfiles(join(root, "profiles"), "a", root);
      writeFileSync(
        join(root, "Local State"),
        JSON.stringify({
          profile: {
            info_cache: {
              Default: { name: "Work" },
              "../x": { name: "bad" },
              "Profile 2": { name: "Other" },
            },
          },
        }),
      );
      mkdirSync(join(root, "Default"));
      const urls = [
        "https://example.org/private?key=secret",
        "https://example.org/again",
        "http://example.com",
        "https://user@other.org/",
        "file:///secret",
        "https://127.0.0.1/login",
      ];
      writeFileSync(
        join(root, "Default", "Bookmarks"),
        JSON.stringify({ roots: { bar: { children: urls.map((url) => ({ url })) } } }),
      );
      symlinkSync(join(root, "Default"), join(root, "Profile 2"));
      expect(store.setup({ kind: "sources" }).sources).toHaveLength(2);
      expect(() => store.setup({ kind: "import", source: "Profile 2" })).toThrow();
      expect(BrowserProfileActionSchema.safeParse({ kind: "import", source: "../x" }).success).toBe(
        false,
      );
      const data = store.setup({ kind: "import", source: "Default" });
      expect(data.profiles?.at(-1)).toEqual({
        id: data.active,
        name: "Work",
        permissions: 0,
        sites: ["https://example.org"],
      });
      store.allow(data.active!, "saved-permission", true);
      const again = store.setup({ kind: "import", source: "Default" });
      expect(again.active).toBe(data.active);
      expect(again.profiles).toHaveLength(2);
      expect(store.granted(["saved-permission"])).toBeUndefined();
      expect(() =>
        store.setup({ kind: "open", id: data.active!, site: "https://other.org" }),
      ).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
