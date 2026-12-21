import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { app } from "electron";
import { readChromeCookies, type Batch } from "./chrome-cookies";
import type { CookieWorkerRequest, CookieWorkerResponse } from "./chrome-cookie-worker";

// 120s keychain child-process timeout plus headroom for database and decryption work.
const workerTimeoutMs = 150_000;

class WorkerBootstrapError extends Error {}

function workerEntryCandidates(): string[] {
  const explicit = process.env.ATEAM_CHROME_COOKIE_WORKER;
  if (explicit) return [explicit];
  const file = "chrome-cookie-worker.cjs";
  const candidates = [
    // Packaged build: electron-builder unpacks the worker so worker_threads can
    // load it through a real path instead of reading inside app.asar.
    join(process.resourcesPath, "app.asar.unpacked", "out", "main", file),
    // electron-vite dev / preview runs from apps/desktop/out/main.
    join(app.getAppPath(), "out", "main", file),
    // Bundled main code lives in out/main/chunks; this file is one level up.
    join(__dirname, "..", file),
    join(__dirname, file),
  ];
  return candidates;
}

function resolveWorkerEntry(): string | undefined {
  return workerEntryCandidates().find((candidate) => existsSync(candidate));
}

function runWorker(entry: string, request: CookieWorkerRequest): Promise<Batch> {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let responded = false;
    const worker = new Worker(entry);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      rejectPromise(new Error("chrome_cookies_worker_timeout"));
    }, workerTimeoutMs);
    worker.once("message", (response: CookieWorkerResponse) => {
      responded = true;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (response.ok) resolvePromise(response.batch);
      else rejectPromise(new Error(response.error));
    });
    worker.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      // Before the first response this is a module-load/thread bootstrap
      // failure (packaging/path issue); mark it so the caller can safely run
      // the same electron-free implementation in-process. Runtime import errors
      // are delivered as { ok: false } messages and never reach this branch.
      rejectPromise(responded ? error : new WorkerBootstrapError(error.message));
    });
    worker.postMessage(request);
  });
}

// SQLite + decryption must not block the Electron main thread (and its IPC).
// Unit tests, source layouts without the bundled worker and bootstrap failures
// stay on the in-process implementation, which shares the exact same code.
export async function readChromeCookiesOffThread(
  root: string,
  source: string,
  sites: string[],
): Promise<Batch> {
  if (process.env.VITEST === "1" || process.env.ATEAM_CHROME_COOKIES_IN_PROCESS === "1")
    return readChromeCookies(root, source, sites);
  const entry = resolveWorkerEntry();
  if (!entry) return readChromeCookies(root, source, sites);
  try {
    return await runWorker(entry, { id: 1, root, source, sites });
  } catch (error) {
    if (error instanceof WorkerBootstrapError) return readChromeCookies(root, source, sites);
    throw error;
  }
}
