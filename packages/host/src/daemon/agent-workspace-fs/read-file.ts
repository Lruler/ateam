import { classifyPreviewFile, mimeFromFilename } from '@ateam/shared';
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { AgentWorkspaceFileReadParams, AgentWorkspaceFileReadResult } from '../../protocol.js';
import { AgentWorkspaceFsError } from './error.js';
import { parseAndResolveVirtualPath } from './parse-virtual-path.js';
import { resolveAgentWorkspaceBaseDir, type ResolveAgentWorkspaceBaseDeps } from './source.js';

/**
 * Daemon handler for `agent_workspace_file_read` (#task:811).
 *
 * Reads a single file under the agent home dir by virtual path. The
 * helper does the security work (segment-shape parse, per-segment
 * lstat-walk to refuse symlinks intermediate or leaf, realpath
 * boundary check, root-symlink rejection); this function only adds the
 * "is it a file?" check and a hard read cap.
 *
 * Surface contract:
 *  - `forbidden_path` — bad shape OR symlink in chain OR realpath
 *    escape. The route projects 400/403; the daemon never reveals
 *    which one it was on the wire.
 *  - `not_found` — graceful ENOENT/ENOTDIR along the walk OR the
 *    final entry is a directory (you can't read a dir as a file).
 *  - `fs_unavailable` — hard fs failure (perm/IO/EROFS); 503.
 *  - `internal_error` — anything else; 500.
 */
export interface ReadAgentWorkspaceFileDeps extends ResolveAgentWorkspaceBaseDeps {}

// Both representations fit within the existing 4 MiB workspace-file frame.
// 512 KiB of text can grow to 3 MiB when escaped, and 2 MiB of image bytes
// grow to about 2.67 MiB as base64.
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const TRUNCATED_SUFFIX = '\n\n… (truncated)';

export async function readAgentWorkspaceFile(
  params: AgentWorkspaceFileReadParams,
  deps: ReadAgentWorkspaceFileDeps,
): Promise<AgentWorkspaceFileReadResult> {
  const baseDir = resolveAgentWorkspaceBaseDir(params, deps);
  let resolved;
  try {
    resolved = await parseAndResolveVirtualPath(params.path, baseDir);
  } catch (err) {
    throw toFsError(err);
  }
  if (!resolved.ok) {
    throw new AgentWorkspaceFsError(
      resolved.code,
      resolved.code === 'forbidden_path'
        ? 'path is not a readable file under the agent home dir'
        : 'path not found',
    );
  }
  // The helper guarantees `resolved.lstat` is the lstat of the leaf
  // (and that it is NOT a symlink — symlinks short-circuit to
  // forbidden_path). Refuse directories here: a `not_found` is the
  // honest answer for "no readable file at this path".
  if (!resolved.lstat.isFile()) {
    throw new AgentWorkspaceFsError('not_found', 'path is not a regular file');
  }
  const name = params.path.split('/').pop() ?? '';
  const type = params.include_preview ? classifyPreviewFile(name) : null;
  const imageMime = type?.kind === 'image' ? type.mime : null;
  const metadata = {
    path: params.path,
    size: resolved.lstat.size,
    mtime: resolved.lstat.mtimeMs,
  };
  const unavailable = (reason: 'size' | 'format'): AgentWorkspaceFileReadResult => ({
    ok: true,
    file: { ...metadata, content: '', truncated: false, preview: { kind: 'unavailable', reason } },
  });

  try {
    const handle = await fs.open(resolved.real, 'r');
    try {
      if (imageMime && metadata.size > MAX_IMAGE_BYTES) return unavailable('size');
      const limit = imageMime ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
      const bytes = await readBounded(handle, limit);
      const truncated = metadata.size > limit || bytes.length > limit;

      if (imageMime) {
        if (truncated) return unavailable('size');
        if (bytes.length === 0 || bytes.length < metadata.size) return unavailable('format');
        return {
          ok: true,
          file: {
            ...metadata,
            content: '',
            truncated: false,
            preview: { kind: 'image', mime_type: imageMime, data_base64: bytes.toString('base64') },
          },
        };
      }

      const previewBytes = bytes.subarray(0, limit);
      if (params.include_preview && !isTextPreview(name, previewBytes, truncated, type !== null)) {
        return unavailable('format');
      }
      return {
        ok: true,
        file: {
          ...metadata,
          content: previewBytes.toString('utf8') + (truncated ? TRUNCATED_SUFFIX : ''),
          truncated,
        },
      };
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (err) {
    throw toFsError(err);
  }
}

async function readBounded(handle: FileHandle, limit: number): Promise<Buffer> {
  // Each read may be short. The extra byte catches growth after lstat, and
  // only the initialized prefix is returned if the file shrinks.
  const buffer = Buffer.allocUnsafe(limit + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}

function isTextPreview(
  name: string,
  bytes: Buffer,
  truncated: boolean,
  knownText: boolean,
): boolean {
  if (bytes.includes(0)) return false;
  if (knownText) return true;
  if (mimeFromFilename(name)) return false;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
    return !/[\x01-\x08\x0e-\x1f]/.test(text);
  } catch {
    return false;
  }
}

function toFsError(err: unknown): AgentWorkspaceFsError {
  if (err instanceof AgentWorkspaceFsError) return err;
  const code = (err as { code?: unknown })?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new AgentWorkspaceFsError('not_found', 'path not found');
  }
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) {
    return new AgentWorkspaceFsError(
      'fs_unavailable',
      err instanceof Error ? err.message : String(err),
    );
  }
  return new AgentWorkspaceFsError(
    'internal_error',
    err instanceof Error ? err.message : String(err),
  );
}
