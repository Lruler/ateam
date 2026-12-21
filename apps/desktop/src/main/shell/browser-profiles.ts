import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  BrowserSiteAccessSchema,
  type BrowserSetup,
  type BrowserSetupAction,
  type BrowserSiteRequest,
  type ChromeSitePreview,
} from "@ateam/shared";
import { DatabaseSync } from "node:sqlite";
import { checkUrl } from "@ateam/host/browser-runtime";
import { chromeCookieSites } from "./chrome-cookies";

const uuid = z.string().uuid();
const profile = z.object({
  id: uuid,
  name: z.string().min(1).max(48),
  sites: z.array(z.string().max(512)).max(128),
  source: z.string().optional(),
  access: BrowserSiteAccessSchema.optional(),
  // Imports made by the intervening desktop build may have a separate
  // partition UUID. Keep the login partition and accept both on-disk shapes.
  partitionId: uuid.optional(),
  grants: z
    .array(
      z.union([
        z.string().regex(/^[0-9a-f]{64}$/),
        z.object({ origin: z.string(), key: z.string().regex(/^[0-9a-f]{64}$/) }),
      ]),
    )
    .max(512),
});
const schema = z.object({ active: uuid, profiles: z.array(profile).min(1).max(12) });
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const chromeId = /^(?:Default|Profile [0-9]{1,6})$/;

function readJson(path: string) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 8 * 1024 * 1024) throw Error("invalid_browser_file");
  return JSON.parse(readFileSync(path, "utf8"));
}

// Only called after an explicit user action. Never expose paths or raw Chrome records to agents.
function sources(root: string) {
  if (!existsSync(join(root, "Local State"))) return [];
  const cache = readJson(join(root, "Local State"))?.profile?.info_cache ?? {};
  return Object.keys(cache)
    .filter((id) => chromeId.test(id))
    .slice(0, 32)
    .map((id) => ({
      id,
      name:
        typeof cache[id]?.name === "string" && cache[id].name.trim()
          ? cache[id].name.trim().slice(0, 48)
          : id,
    }));
}
function origin(value: unknown) {
  if (typeof value !== "string" || value.length > 16384) return;
  try {
    const url = checkUrl(value);
    if (url.protocol === "https:" && url.origin.length <= 512) return url.origin;
  } catch {
    /* Ignore unsupported addresses. */
  }
}
function bookmarkSites(root: string, source: string) {
  const dir = join(root, source);
  if (!lstatSync(dir).isDirectory()) throw Error("invalid_source");
  const file = join(dir, "Bookmarks");
  if (!existsSync(file)) return [];
  const pending: unknown[] = Object.values(readJson(file)?.roots ?? {});
  const sites = new Set<string>();
  while (pending.length && sites.size < 128) {
    const node = pending.pop() as { url?: unknown; children?: unknown[] } | undefined;
    if (Array.isArray(node?.children)) for (const child of node.children) pending.push(child);
    const site = origin(node?.url);
    if (site) sites.add(site);
  }
  return [...sites].sort();
}

function previewSites(root: string, source: string, history: boolean): ChromeSitePreview {
  const dir = join(root, source);
  const bookmarks = bookmarkSites(root, source);
  const startup = new Set<string>();
  const preferences = join(dir, "Preferences");
  if (existsSync(preferences)) {
    const settings = readJson(preferences);
    const pages = settings?.session?.startup_urls;
    for (const entry of [settings?.homepage, ...(Array.isArray(pages) ? pages.slice(0, 32) : [])]) {
      const site = origin(entry);
      if (site && !bookmarks.includes(site)) startup.add(site);
    }
  }
  const result: ChromeSitePreview = { source, bookmarks, startup: [...startup], frequent: [] };
  if (!history) return result;
  // Optional, local, read-only. No title, path, query, visit time or count goes to the renderer.
  const path = join(dir, "History");
  try {
    if (!lstatSync(path).isFile()) throw Error("history_unavailable");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
      const rows = db
        .prepare(`
        WITH recent AS (
          SELECT url, visit_count FROM urls WHERE hidden = 0
          ORDER BY last_visit_time DESC LIMIT 2000
        )
        SELECT substr(url, 1, instr(substr(url, 9) || '/', '/') + 7) AS site
        FROM recent WHERE url GLOB 'https://*'
        GROUP BY site ORDER BY SUM(visit_count) DESC LIMIT 128
      `)
        .all();
      const seen = new Set([...bookmarks, ...startup]);
      for (const row of rows) {
        const site = origin(row.site);
        if (site && !seen.has(site)) {
          seen.add(site);
          result.frequent.push(site);
        }
        if (result.frequent.length === 32) break;
      }
    } finally {
      db.close();
    }
  } catch {
    result.historyUnavailable = true;
  }
  return result;
}

// Per-conversation grants are opaque. Explicit site access is visible to the profile owner.
// The Chromium session itself stays in Electron's private partition.
export class WorkProfiles {
  private readonly file: string;
  private preview?: ChromeSitePreview;
  private readonly scope: string;
  private data: z.infer<typeof schema>;
  constructor(
    directory: string,
    viewer: string,
    private readonly chromeRoot: string,
  ) {
    this.scope = digest(JSON.stringify([directory, viewer]));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = join(directory, this.scope + ".json");
    if (existsSync(this.file)) {
      this.data = schema.parse(readJson(this.file));
      this.find(this.data.active);
    } else {
      const id = randomUUID();
      this.data = { active: id, profiles: [{ id, name: "Ateam", sites: [], grants: [] }] };
      this.save(this.data);
    }
  }
  private save(next: typeof this.data) {
    const validated = schema.parse(next);
    const tmp = this.file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(validated), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, this.file);
    this.data = validated;
  }
  private find(id: string) {
    const row = this.data.profiles.find((p) => p.id === id);
    if (!row) throw Error("profile_unavailable");
    return row;
  }
  partition(id: string) {
    const row = this.find(id);
    return "persist:ateam-work-" + this.scope + "-" + (row.partitionId ?? id);
  }
  get activeId() {
    return this.data.active;
  }
  granted(keys: string[], request?: BrowserSiteRequest) {
    const row = this.find(this.data.active);
    const grant = row.access;
    if (
      request &&
      grant &&
      grant.agentId === request.agentId &&
      (grant.intent === "interact" || grant.intent === request.intent) &&
      row.sites.includes(request.origin) &&
      grant.sites.includes(request.origin)
    )
      return row.id;
    return keys.some((k) => row.grants.includes(digest(k))) ? row.id : undefined;
  }
  allow(id: string, key: string, remember: boolean) {
    const row = this.find(id);
    if (!remember) return;
    const value = digest(key);
    if (row.grants.includes(value)) return;
    this.save({
      ...this.data,
      profiles: this.data.profiles.map((p) =>
        p === row ? { ...p, grants: [...p.grants.slice(-511), value] } : p,
      ),
    });
  }
  prepareImport(action: Extract<BrowserSetupAction, { kind: "import" }>) {
    let before = this.data;
    const next = structuredClone(before);
    const src = sources(this.chromeRoot).find((s) => s.id === action.source);
    if (!src) throw Error("invalid_source");
    const previous = next.profiles.find((p) => p.source === src.id);
    let sites: string[] = [];
    if (action.sites) {
      const scan = this.preview;
      if (!scan || scan.source !== action.source) throw Error("preview_expired");
      const candidates = new Set([
        ...scan.bookmarks,
        ...scan.startup,
        ...scan.frequent,
        ...(scan.cookieSites ?? []),
      ]);
      sites = [...new Set(action.sites)];
      if (sites.some((site) => !candidates.has(site) || origin(site) !== site))
        throw Error("unknown_site");
    } else {
      if (action.cookies) throw Error("invalid_cookie_sites");
      sites = bookmarkSites(this.chromeRoot, action.source);
    }
    if (
      action.access &&
      (!action.sites || action.access.sites.some((site) => !sites.includes(site)))
    )
      throw Error("invalid_access");
    const access = action.access;
    if (previous) {
      // Remembered chat grants refer to the previous selection and account.
      previous.grants = [];
      previous.sites = sites;
      previous.access = access;
      previous.name = src.name;
      next.active = previous.id;
    } else {
      const id = randomUUID();
      next.profiles.push({
        id,
        name: src.name,
        grants: [],
        source: src.id,
        sites,
        ...(access ? { access } : {}),
      });
      next.active = id;
    }

    schema.parse(next);
    const id = next.active;
    return {
      id,
      sites,
      existing: !!previous,
      partition: previous ? this.partition(id) : "persist:ateam-work-" + this.scope + "-" + id,
      beforeCookieWrite: () => {
        if (this.data !== before) throw Error("profile_busy");
        // A cancelled write may already have changed the existing login.
        if (previous && action.cookies) {
          this.setup({ kind: "revoke", id });
          before = this.data;
        }
      },
      commit: (writtenHosts: ReadonlySet<string> = new Set()) => {
        if (this.data !== before) throw Error("profile_busy");
        if (action.cookies && access) {
          const row = next.profiles.find((p) => p.id === id)!;
          const confirmed = access.sites.filter((site) => writtenHosts.has(new URL(site).hostname));
          row.access = confirmed.length ? { ...access, sites: confirmed } : undefined;
        }
        this.save(next);
        this.preview = undefined;
        return this.setup({ kind: "profiles" });
      },
    };
  }
  setup(
    action: Exclude<BrowserSetupAction, string | { kind: "cancel_import" }>,
  ): Partial<BrowserSetup> {
    const next = structuredClone(this.data);
    if (action.kind === "open") {
      if (
        !this.find(action.id).sites.includes(action.site) ||
        checkUrl(action.site).origin !== action.site
      )
        throw Error("unknown_bookmark");
      return this.setup({ kind: "profiles" });
    }
    if (action.kind === "sources") return { sources: sources(this.chromeRoot) };
    if (action.kind === "preview_import") {
      this.preview = undefined;
      if (!sources(this.chromeRoot).some((s) => s.id === action.source))
        throw Error("invalid_source");
      this.preview = previewSites(this.chromeRoot, action.source, action.history);
      if (action.cookies) {
        const known = new Set([
          ...this.preview.bookmarks,
          ...this.preview.startup,
          ...this.preview.frequent,
        ]);
        this.preview.cookieSites = [];
        try {
          this.preview.cookieSites = chromeCookieSites(this.chromeRoot, action.source).filter(
            (site) => !known.has(site),
          );
        } catch {
          this.preview.cookiesUnavailable = true;
        }
      }
      if (next.profiles.some((p) => p.source === action.source)) this.preview.reimport = true;
      return { importPreview: structuredClone(this.preview) };
    }
    if (action.kind === "import") {
      if (action.cookies) throw Error("cookie_import_required");
      return this.prepareImport(action).commit();
    }
    if (action.kind === "create") {
      const id = randomUUID();
      next.profiles.push({ id, name: action.name, sites: [], grants: [] });
      next.active = id;
    } else if (action.kind !== "profiles") {
      this.find(action.id);
      if (action.kind === "choose") next.active = action.id;
      else {
        const selected = next.profiles.find((p) => p.id === action.id)!;
        selected.grants = [];
        delete selected.access;
      }
    }
    if (action.kind !== "profiles") this.save(next);
    return {
      active: next.active,
      profiles: next.profiles.map(({ grants, source: _source, partitionId: _partition, ...p }) => ({
        ...p,
        permissions:
          grants.filter((g) => typeof g === "string").length + (p.access?.sites.length ?? 0),
      })),
    };
  }
}
