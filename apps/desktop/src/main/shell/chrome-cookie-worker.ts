import { parentPort } from "node:worker_threads";
import { readChromeCookies, type Batch } from "./chrome-cookies";

// Runs SQLite reads and AES decryption off the Electron main thread, matching
// Meridian's ThreadPool boundary. The keychain prompt itself is spawned from
// this worker via /usr/bin/security. Cookie values are structured-cloned back
// to the main thread only for session.cookies.set; this file never writes them.
export type CookieWorkerRequest = {
  id: number;
  root: string;
  source: string;
  sites: string[];
};

export type CookieWorkerResponse =
  | { id: number; ok: true; batch: Batch }
  | { id: number; ok: false; error: string };

export async function handleCookieWorkerRequest(
  request: CookieWorkerRequest,
): Promise<CookieWorkerResponse> {
  try {
    const batch = await readChromeCookies(request.root, request.source, request.sites);
    return { id: request.id, ok: true, batch };
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : "chrome_cookies_unavailable",
    };
  }
}

if (parentPort) {
  parentPort.on("message", async (request: CookieWorkerRequest) => {
    parentPort!.postMessage(await handleCookieWorkerRequest(request));
  });
}
