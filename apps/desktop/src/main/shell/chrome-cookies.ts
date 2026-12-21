import { execFile } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
// Keep this import on the electron-free routing module: chrome-cookie-worker.ts
// loads this file in a worker_thread, where the browser-runtime barrel is unsafe.
import { checkUrl } from "@ateam/host/browser-use/routing";
import type { ChromeCookieImportResult } from "@ateam/shared";

// Format references: Chromium os_crypt_mac.mm, Meridian arc_logins.cc and yt-dlp/cookies.py.
// Browser migration comparison and pinned sources: docs/chrome-cookie-import-research.md.
// Secrets stay in the importing thread; neither preview nor results contain cookie values.
const epoch = 11644473600;
const limit = 10000;
const sameSites = ["no_restriction", "lax", "strict"] as const;
export type Cookie = Electron.CookiesSetDetails;
export type Batch = {
  cookies: Cookie[];
  skipped: number;
  failed: number;
};

function database<T>(root: string, source: string, read: (db: DatabaseSync) => T): T {
  try {
    if (!/^(?:Default|Profile [0-9]{1,6})$/.test(source)) throw Error();
    const dir = join(root, source);
    if (!lstatSync(dir).isDirectory()) throw Error();
    const network = join(dir, "Network");
    if (existsSync(network) && !lstatSync(network).isDirectory()) throw Error();
    const file = existsSync(join(network, "Cookies"))
      ? join(network, "Cookies")
      : join(dir, "Cookies");
    if (!lstatSync(file).isFile()) throw Error();
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250; BEGIN;");
      return read(db);
    } finally {
      db.close();
    }
  } catch {
    throw Error("chrome_cookies_unavailable");
  }
}

function hostOrigin(host: string) {
  if (!/^\.?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)) throw Error("invalid_cookie_domain");
  return checkUrl("https://" + host.replace(/^\./, "")).origin;
}

export function chromeCookieSites(root: string, source: string): string[] {
  return database(root, source, (db) => {
    const rows = db
      .prepare(`SELECT DISTINCT host_key FROM cookies
      WHERE is_persistent = 0 OR expires_utc / 1000000.0 - ${epoch} > ?
      ORDER BY host_key LIMIT 2000`)
      .all(Date.now() / 1000);
    const sites = new Set<string>();
    for (const row of rows) {
      try {
        sites.add(hostOrigin(String(row.host_key)));
      } catch {
        /* Ignore unsupported sites. */
      }
    }
    return [...sites];
  });
}

// The security CLI exits with the Security framework OSStatus reduced to its
// low 8 bits (measured: missing item -25300 -> 44). Keep the mapping conservative
// and never surface stderr to the UI: it can name the user's keychain path.
export function chromeKeychainError(error: unknown, stderr?: Buffer): string {
  const status =
    typeof error === "object" && error !== null && "code" in error
      ? Number((error as { code?: unknown }).code)
      : Number.NaN;
  const detail = stderr?.toString("utf8") ?? "";
  if (status === 44 || /could not be found/i.test(detail))
    return "chrome_cookies_keychain_not_found";
  if (
    status === 128 || // errSecUserCanceled
    status === 51 || // errSecAuthFailed (-25293 & 0xff)
    /user cancel|cancell?ed|authentication failed|authorization failed/i.test(detail)
  )
    return "chrome_cookies_keychain_denied";
  return "chrome_cookies_keychain";
}

// Run only when the user confirms Cookie import. macOS may show its own access prompt.
// Discard child-process output: stdout contains the keychain secret.
export function chromeCookiePassword(): Promise<Buffer> {
  if (process.platform !== "darwin") return Promise.reject(Error("chrome_cookies_unsupported"));
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-w", "-a", "Chrome", "-s", "Chrome Safe Storage"],
      { encoding: "buffer", timeout: 120000, maxBuffer: 16384 },
      (error, stdout, stderr) => {
        const erase = (value: string | Buffer) => {
          if (Buffer.isBuffer(value)) value.fill(0);
        };
        const fail = (code: string) => {
          erase(stdout);
          erase(stderr);
          reject(Error(code));
        };
        if (error || !stdout.length) {
          fail(error ? chromeKeychainError(error, stderr) : "chrome_cookies_keychain");
          return;
        }
        let end = stdout.length;
        while (end && stdout[end - 1] === 10) end--;
        if (!end) {
          fail("chrome_cookies_keychain");
          return;
        }
        const password = Buffer.from(stdout.subarray(0, end));
        erase(stdout);
        erase(stderr);
        resolve(password);
      },
    );
  });
}

function decrypt(encrypted: Uint8Array, host: string, version: number, key: Buffer) {
  const blob = Buffer.from(encrypted);
  if (blob.subarray(0, 3).toString() !== "v10") throw Error("unsupported_cookie_encryption");
  const cipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 32));
  const plaintext = Buffer.concat([cipher.update(blob.subarray(3)), cipher.final()]);
  try {
    if (version >= 24) {
      const hash = createHash("sha256").update(host).digest();
      if (plaintext.length < 32 || !timingSafeEqual(hash, plaintext.subarray(0, 32)))
        throw Error("invalid_cookie_domain_hash");
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(
      plaintext.subarray(version >= 24 ? 32 : 0),
    );
  } finally {
    plaintext.fill(0);
  }
}

export async function readChromeCookies(
  root: string,
  source: string,
  sites: string[],
  password: () => Promise<Buffer> = chromeCookiePassword,
): Promise<Batch> {
  if (!sites.length || sites.length > 128) throw Error("invalid_cookie_sites");
  const hosts = sites.map((site) => {
    const url = checkUrl(site);
    if (url.protocol !== "https:" || url.origin !== site) throw Error("invalid_cookie_sites");
    return url.hostname;
  });
  const domains = new Set<string>();
  for (const host of hosts) {
    domains.add(host);
    const labels = host.split(".");
    for (let n = 0; n < labels.length - 1; n++) domains.add("." + labels.slice(n).join("."));
  }
  const { rows, version } = database(root, source, (db) => {
    const version = Number(db.prepare("SELECT value FROM meta WHERE key = 'version'").get()?.value);
    if (!Number.isInteger(version) || version < 1) throw Error();
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(cookies)")
        .all()
        .map((c) => c.name),
    );
    const partition = columns.has("top_frame_site_key")
      ? "top_frame_site_key"
      : "'' AS top_frame_site_key";
    const rows = db
      .prepare(`SELECT host_key, name, value, encrypted_value, path, is_secure,
      is_httponly, samesite, is_persistent, expires_utc / 1000000.0 - ${epoch} AS expiration,
      ${partition} FROM cookies WHERE host_key IN (${[...domains].map(() => "?").join(",")})
      AND (is_persistent = 0 OR expires_utc / 1000000.0 - ${epoch} > ?)
      LIMIT ${limit + 1}`)
      .all(...domains, Date.now() / 1000);
    if (rows.length > limit) throw Error();
    return { rows, version };
  });
  const batch: Batch = { cookies: [], skipped: 0, failed: 0 };
  let key: Buffer | undefined;
  let decrypted = 0;
  let decryptionFailed = 0;
  try {
    for (const row of rows) {
      // Electron cookies.set cannot represent CHIPS. Never turn a partitioned cookie into a global one.
      if (row.top_frame_site_key) {
        batch.skipped++;
        continue;
      }
      const blob = row.encrypted_value;
      if (!(blob instanceof Uint8Array)) {
        batch.failed++;

        continue;
      }
      if (blob.length && Buffer.from(blob.subarray(0, 3)).toString() !== "v10") {
        batch.skipped++;
        continue;
      }
      if (blob.length && !key) {
        const secret = await password();
        try {
          if (!secret.length) throw Error("chrome_cookies_keychain");
          key = pbkdf2Sync(secret, "saltysalt", 1003, 16, "sha1");
        } finally {
          secret.fill(0);
        }
      }
      try {
        const host = String(row.host_key);
        const url = hostOrigin(host);
        if (
          !hosts.some((h) =>
            host.startsWith(".") ? h === host.slice(1) || h.endsWith(host) : h === host,
          )
        )
          throw Error();
        if (
          typeof row.path !== "string" ||
          !row.path.startsWith("/") ||
          typeof row.name !== "string" ||
          typeof row.value !== "string" ||
          ![-1, 0, 1, 2].includes(Number(row.samesite))
        )
          throw Error();
        let value = row.value;
        if (blob.length) {
          try {
            value = decrypt(blob, host, version, key!);
            decrypted++;
          } catch {
            decryptionFailed++;
            batch.failed++;

            continue;
          }
        }
        const cookie: Cookie = {
          url: url + row.path,
          name: row.name,
          value,
          path: row.path,
          secure: row.is_secure === 1,
          httpOnly: row.is_httponly === 1,
          sameSite: row.samesite === -1 ? "unspecified" : sameSites[Number(row.samesite)],
          ...(host.startsWith(".") ? { domain: host } : {}),
          ...(row.is_persistent === 1 ? { expirationDate: Number(row.expiration) } : {}),
        };
        batch.cookies.push(cookie);
      } catch {
        batch.failed++;
      }
    }
    // A stale/wrong key must fail before any destination/profile mutation, even if
    // some plaintext cookies were readable. Individual corrupt rows remain partial failures.
    if (decryptionFailed > 0 && decrypted === 0) {
      batch.cookies.length = 0;
      throw Error("chrome_cookies_decrypt_failed");
    }
    return batch;
  } finally {
    key?.fill(0);
  }
}

export async function writeChromeCookies(
  batch: Batch,
  target: Pick<Electron.Cookies, "set" | "flushStore">,
  check: () => void,
  written?: (cookie: Cookie) => void,
): Promise<ChromeCookieImportResult> {
  const result = { imported: 0, skipped: batch.skipped, failed: batch.failed };
  try {
    for (const cookie of batch.cookies) {
      check();
      try {
        await target.set(cookie);
        written?.(cookie);
        result.imported++;
      } catch {
        result.failed++;
      }
    }
    check();
    try {
      await target.flushStore();
    } catch {
      throw Error("chrome_cookies_write_failed");
    }
    check();
    return result;
  } finally {
    batch.cookies.length = 0;
  }
}
