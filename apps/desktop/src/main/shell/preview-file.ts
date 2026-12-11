import { dialog, protocol, type BrowserWindow, type Session } from "electron";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { isPreviewFilePath, PREVIEW_FILE_BYTE_LIMIT } from "@silverhand/shared";

export const PREVIEW_FILE_SCHEME = "done-preview";

export class PreviewFileTooLargeError extends Error {}

export function registerPreviewFileScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: PREVIEW_FILE_SCHEME, privileges: { standard: true, secure: true } },
  ]);
}

/** This partition can serve one in-memory document at a time. It has no disk resolver. */
export function servePreviewDocument(
  session: Session,
  source: () => { url: URL | null; html: string | null },
): void {
  session.protocol.handle(PREVIEW_FILE_SCHEME, (request) => {
    const { url, html } = source();
    const received = new URL(request.url);
    if (
      request.method !== "GET" ||
      html === null ||
      url?.host !== received.host ||
      url.pathname !== received.pathname ||
      received.username ||
      received.password
    ) {
      return new Response(null, { status: 404 });
    }
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-DNS-Prefetch-Control": "off",
        "Connection-Allowlist": "()",
        "Content-Security-Policy": [
          "default-src 'none'",
          "script-src 'unsafe-inline'",
          "style-src 'unsafe-inline'",
          "img-src data: blob:",
          "font-src data:",
          "media-src data: blob:",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join("; "),
      },
    });
  });
}

export async function pickPreviewFile(
  owner: BrowserWindow,
  suggestion: unknown,
): Promise<{ path: string; filename: string } | null> {
  const defaultPath =
    typeof suggestion === "string" && isAbsolute(suggestion) && isPreviewFilePath(suggestion)
      ? suggestion
      : undefined;
  const result = await dialog.showOpenDialog(owner, {
    properties: ["openFile"],
    defaultPath,
  });
  const selected = result.filePaths[0];
  if (result.canceled || !selected) return null;
  return { path: await realpath(selected), filename: basename(selected) };
}

export async function readPreviewFile(
  path: string,
  expected?: { dev: bigint; ino: bigint },
): Promise<Uint8Array> {
  if ((await realpath(path)) !== path) throw new Error("Preview file location changed");
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile()) throw new Error("Preview requires a regular file");
    if (expected && (expected.dev !== stat.dev || expected.ino !== stat.ino))
      throw new Error("Preview file changed before opening");
    if (stat.size > BigInt(PREVIEW_FILE_BYTE_LIMIT))
      throw new PreviewFileTooLargeError("Preview file is too large");
    // Reserve one extra byte to detect a file that grew after the size check.
    const bytes = new Uint8Array(Number(stat.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length === bytes.length) throw new Error("Preview file changed during read");
    if ((await realpath(path)) !== path) throw new Error("Preview file location changed");
    const current = await lstat(path, { bigint: true });
    if (current.dev !== stat.dev || current.ino !== stat.ino)
      throw new Error("Preview file changed during read");
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}
