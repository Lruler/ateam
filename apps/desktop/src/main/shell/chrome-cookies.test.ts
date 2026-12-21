import { afterEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  chromeCookiePassword,
  chromeCookieSites,
  chromeKeychainError,
  readChromeCookies,
  writeChromeCookies,
} from "./chrome-cookies";
import { handleCookieWorkerRequest } from "./chrome-cookie-worker";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

const directories: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(version = 24, network = true, partitionColumn = true) {
  const root = mkdtempSync(join(tmpdir(), "ateam-cookie-test-"));
  directories.push(root);
  const dir = join(root, "Default", ...(network ? ["Network"] : []));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "Cookies");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE meta (key TEXT, value TEXT);
    INSERT INTO meta VALUES ('version', '${version}');
    CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB,
    path TEXT, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER,
    is_persistent INTEGER, expires_utc INTEGER ${partitionColumn ? ", top_frame_site_key TEXT" : ""});`);
  db.close();
  const secret = Buffer.from("fixture secret only");
  const password = vi.fn(async () => Buffer.from(secret));
  function encrypted(host: string, value: string) {
    const key = pbkdf2Sync(secret, "saltysalt", 1003, 16, "sha1");
    const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 32));
    const clear = Buffer.concat([
      ...(version >= 24 ? [createHash("sha256").update(host).digest()] : []),
      Buffer.from(value),
    ]);
    return Buffer.concat([Buffer.from("v10"), cipher.update(clear), cipher.final()]);
  }
  function add(
    overrides: Partial<{
      host: string;
      name: string;
      value: string;
      blob: Buffer;
      path: string;
      secure: number;
      httpOnly: number;
      sameSite: number;
      persistent: number;
      expires: bigint;
      partition: string;
    }> = {},
  ) {
    const row = {
      host: "portal.example.org",
      name: "session",
      value: "",
      blob: encrypted("portal.example.org", "secret-value"),
      path: "/",
      secure: 1,
      httpOnly: 1,
      sameSite: 1,
      persistent: 1,
      expires: BigInt(Math.floor(Date.now() / 1000) + 3600 + 11644473600) * 1000000n,
      partition: "",
      ...overrides,
    };
    const db = new DatabaseSync(file);
    try {
      const values = [
        row.host,
        row.name,
        row.value,
        row.blob,
        row.path,
        row.secure,
        row.httpOnly,
        row.sameSite,
        row.persistent,
        row.expires,
        ...(partitionColumn ? [row.partition] : []),
      ];
      db.prepare(`INSERT INTO cookies VALUES (${values.map(() => "?").join(",")})`).run(...values);
    } finally {
      db.close();
    }
  }
  const read = (sites = ["https://portal.example.org"]) =>
    readChromeCookies(root, "Default", sites, password);
  return { root, file, add, read, encrypted, password };
}

describe("Chrome cookie import", () => {
  it.runIf(process.platform === "darwin")(
    "reads the fixed keychain entry without exposing child-process errors",
    async () => {
      const stdout = Buffer.from("  fixture password  \n");
      vi.mocked(execFile).mockImplementation((...args) => {
        const done = args.at(-1) as (error: Error | null, data: Buffer) => void;
        done(null, stdout);
        return {} as ReturnType<typeof execFile>;
      });
      expect((await chromeCookiePassword()).toString()).toBe("  fixture password  ");
      expect(stdout.every((byte) => byte === 0)).toBe(true);
      expect(execFile).toHaveBeenCalledWith(
        "/usr/bin/security",
        ["find-generic-password", "-w", "-a", "Chrome", "-s", "Chrome Safe Storage"],
        expect.objectContaining({ timeout: 120000, encoding: "buffer" }),
        expect.any(Function),
      );
      const secret = Buffer.from("sensitive stdout");
      vi.mocked(execFile).mockImplementation((...args) => {
        const done = args.at(-1) as (error: Error | null, data: Buffer) => void;
        done(Error("sensitive stderr"), secret);
        return {} as ReturnType<typeof execFile>;
      });
      await expect(chromeCookiePassword()).rejects.toEqual(Error("chrome_cookies_keychain"));
      expect(secret.every((byte) => byte === 0)).toBe(true);
    },
  );
  it.each([23, 24])(
    "decrypts macOS v10 database v%i and preserves cookie semantics",
    async (version) => {
      const f = fixture(version, version === 24, version === 24);
      f.add();
      f.add({
        host: ".example.org",
        name: "shared",
        blob: f.encrypted(".example.org", "共享登录"),
        sameSite: 0,
      });
      f.add({
        name: "__Host-temporary",
        persistent: 0,
        expires: 0n,
        sameSite: 2,
        blob: f.encrypted("portal.example.org", ""),
      });
      f.add({
        name: "plain",
        value: "plaintext",
        blob: Buffer.alloc(0),
        path: "/workspace",
        secure: 0,
        httpOnly: 0,
        sameSite: -1,
      });
      const result = await f.read();
      expect(result.failed).toBe(0);
      expect(result.skipped).toBe(0);
      expect(result.cookies).toHaveLength(4);
      expect(result.cookies[0]).toMatchObject({
        url: "https://portal.example.org/",
        name: "session",
        value: "secret-value",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
      });
      expect(result.cookies[0]).not.toHaveProperty("domain");
      expect(result.cookies[0]!.expirationDate).toBeGreaterThan(Date.now() / 1000);
      expect(result.cookies[1]).toMatchObject({
        domain: ".example.org",
        value: "共享登录",
        sameSite: "no_restriction",
      });
      expect(result.cookies[2]).toMatchObject({
        name: "__Host-temporary",
        value: "",
        sameSite: "strict",
      });
      expect(result.cookies[2]).not.toHaveProperty("expirationDate");
      expect(result.cookies[3]).toMatchObject({
        path: "/workspace",
        value: "plaintext",
        secure: false,
        httpOnly: false,
        sameSite: "unspecified",
      });
      expect(f.password).toHaveBeenCalledTimes(1);
      const used: Buffer = await f.password.mock.results[0]!.value;
      expect(used.every((byte) => byte === 0)).toBe(true);
    },
  );

  it("imports only host-matching cookies, including parent domain cookies, and ignores expired rows", async () => {
    const f = fixture();
    for (const host of [
      "portal.example.org",
      ".portal.example.org",
      ".example.org",
      "example.org",
      "sibling.example.org",
      ".example.org.attacker.net",
      "evilportal.example.org",
    ])
      f.add({ host, blob: Buffer.alloc(0), value: host });
    f.add({ name: "expired", expires: 1n });
    const batch = await f.read(["https://portal.example.org:8443"]);
    expect(batch.cookies.map((row) => row.value)).toEqual([
      "portal.example.org",
      ".portal.example.org",
      ".example.org",
    ]);
    expect(f.password).not.toHaveBeenCalled();
  });

  it("previews domains without decrypting and accepts a WAL database while Chrome has it open", async () => {
    const f = fixture();
    const writer = new DatabaseSync(f.file);
    try {
      writer.exec("PRAGMA journal_mode=WAL;");
      f.add();
      f.add({ host: ".example.org", name: "do-not-show", value: "private", blob: Buffer.alloc(0) });
      f.add({ host: "127.0.0.1" });
      f.add({ host: "expired.example.org", expires: 1n });
      expect(chromeCookieSites(f.root, "Default")).toEqual([
        "https://example.org",
        "https://portal.example.org",
      ]);
      expect(f.password).not.toHaveBeenCalled();
      expect((await f.read()).cookies).toHaveLength(2);
    } finally {
      writer.close();
    }
  });

  it("does not decrypt unsupported formats or flatten partitioned cookies", async () => {
    const f = fixture();
    f.add({ partition: "https://other.example.com" });
    f.add({ blob: Buffer.from("v20unsupported") });
    const batch = await f.read();
    expect(batch).toEqual({ cookies: [], skipped: 2, failed: 0 });
    expect(f.password).not.toHaveBeenCalled();
  });

  it("rejects wrong domain hashes, keys and malformed ciphertext without exposing values", async () => {
    const f = fixture();
    f.add({ blob: f.encrypted("other.example.org", "sensitive") });
    f.add({ blob: Buffer.from("v10broken") });
    f.add();
    const result = await f.read();
    expect(result.failed).toBe(2);
    expect(result.cookies).toHaveLength(1);
    f.password.mockImplementation(async () => Buffer.from("wrong key"));
    await expect(f.read()).rejects.toThrow("chrome_cookies_decrypt_failed");
  });

  it("aborts a wrong-key import before even plaintext cookies can reach the destination", async () => {
    const f = fixture();
    f.add();
    f.add({ name: "plain", value: "readable", blob: Buffer.alloc(0) });
    f.password.mockImplementation(async () => Buffer.from("wrong key"));
    const target = { set: vi.fn(), flushStore: vi.fn() };
    await expect(
      f.read().then((batch) => writeChromeCookies(batch, target, () => {})),
    ).rejects.toThrow("chrome_cookies_decrypt_failed");
    expect(target.set).not.toHaveBeenCalled();
    expect(target.flushStore).not.toHaveBeenCalled();
  });

  it("treats an empty keychain password as an access failure", async () => {
    const f = fixture();
    f.add();
    f.password.mockResolvedValueOnce(Buffer.alloc(0));
    await expect(f.read()).rejects.toThrow("chrome_cookies_keychain");
  });

  it("lets the user retry keychain denial without writing cookies", async () => {
    const f = fixture();
    f.add();
    f.password.mockRejectedValueOnce(Error("chrome_cookies_keychain"));
    await expect(f.read()).rejects.toThrow("chrome_cookies_keychain");
    expect((await f.read()).cookies).toHaveLength(1);
  });

  it("rejects symlinked profiles and cookie files and invalid source paths", async () => {
    const f = fixture();
    symlinkSync(join(f.root, "Default"), join(f.root, "Profile 2"));
    for (const source of ["Profile 2", "../Default"])
      await expect(
        readChromeCookies(f.root, source, ["https://portal.example.org"], f.password),
      ).rejects.toThrow("chrome_cookies_unavailable");
    rmSync(f.file);
    symlinkSync("/etc/hosts", f.file);
    await expect(f.read()).rejects.toThrow("chrome_cookies_unavailable");
    expect(f.password).not.toHaveBeenCalled();
  });

  it("rejects corrupt metadata and unapproved sites before keychain access", async () => {
    const f = fixture();
    for (const sites of [
      [],
      ["http://portal.example.org"],
      ["https://portal.example.org/path"],
      ["https://user@portal.example.org"],
      ["https://127.0.0.1"],
    ])
      await expect(f.read(sites)).rejects.toThrow();
    const db = new DatabaseSync(f.file);
    db.exec("DELETE FROM meta");
    db.close();
    await expect(f.read()).rejects.toThrow("chrome_cookies_unavailable");
    expect(f.password).not.toHaveBeenCalled();
  });

  it("reports partial writes, flushes the store and never returns raw cookies", async () => {
    const f = fixture();
    f.add();
    f.add({ name: "second" });
    const batch = await f.read();
    const target = {
      set: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("private cookie")),
      flushStore: vi.fn().mockResolvedValue(undefined),
    };
    expect(await writeChromeCookies(batch, target, () => {})).toEqual({
      imported: 1,
      skipped: 0,
      failed: 1,
    });
    expect(target.flushStore).toHaveBeenCalledTimes(1);
    expect(batch.cookies).toEqual([]);
  });

  it("stops writing after logout and sanitizes flush failures", async () => {
    const f = fixture();
    f.add();
    f.add({ name: "second" });
    const target = {
      set: vi.fn().mockResolvedValue(undefined),
      flushStore: vi.fn().mockRejectedValue(Error("sensitive cookie")),
    };
    const check = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw Error("expired_session");
      });
    await expect(writeChromeCookies(await f.read(), target, check)).rejects.toThrow(
      "expired_session",
    );
    expect(target.set).toHaveBeenCalledTimes(1);
    expect(target.flushStore).not.toHaveBeenCalled();
    await expect(writeChromeCookies(await f.read(), target, () => {})).rejects.toThrow(
      "chrome_cookies_write_failed",
    );
  });

  it("classifies keychain failures by Security framework exit status and stderr", () => {
    const missing = Buffer.from(
      "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.",
    );
    expect(chromeKeychainError(Object.assign(Error("exit 44"), { code: 44 }), missing)).toBe(
      "chrome_cookies_keychain_not_found",
    );
    expect(chromeKeychainError(Object.assign(Error("exit 128"), { code: 128 }))).toBe(
      "chrome_cookies_keychain_denied",
    );
    expect(chromeKeychainError(Object.assign(Error("exit 51"), { code: 51 }))).toBe(
      "chrome_cookies_keychain_denied",
    );
    expect(
      chromeKeychainError(
        Error("failed"),
        Buffer.from("security: SecKeychainItemCopyContent: User canceled the operation."),
      ),
    ).toBe("chrome_cookies_keychain_denied");
    expect(chromeKeychainError(Error("sensitive detail"))).toBe("chrome_cookies_keychain");
  });

  it("surfaces a missing Chrome Safe Storage item as a distinct keychain error", async () => {
    vi.mocked(execFile).mockImplementation((...args) => {
      const done = args.at(-1) as (
        error: Error & { code?: number },
        stdout: Buffer,
        stderr: Buffer,
      ) => void;
      done(
        Object.assign(Error("Command failed"), { code: 44 }),
        Buffer.alloc(0),
        Buffer.from("The specified item could not be found in the keychain."),
      );
      return {} as ReturnType<typeof execFile>;
    });
    await expect(chromeCookiePassword()).rejects.toThrow("chrome_cookies_keychain_not_found");
  });

  it("handles worker requests and maps failures to error codes without cookie values", async () => {
    const f = fixture();
    f.add({ name: "plain", value: "worker-readable", blob: Buffer.alloc(0) });
    const ok = await handleCookieWorkerRequest({
      id: 7,
      root: f.root,
      source: "Default",
      sites: ["https://portal.example.org"],
    });
    expect(ok.id).toBe(7);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.batch.cookies).toHaveLength(1);
      expect(ok.batch.cookies[0]).toMatchObject({ name: "plain", value: "worker-readable" });
    }
    const failed = await handleCookieWorkerRequest({
      id: 8,
      root: join(f.root, "missing"),
      source: "Default",
      sites: ["https://portal.example.org"],
    });
    expect(failed).toEqual({
      id: 8,
      ok: false,
      error: "chrome_cookies_unavailable",
    });
  });
});
