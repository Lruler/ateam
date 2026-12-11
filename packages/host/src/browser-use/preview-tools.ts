import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  AGENT_PREVIEW_TIMEOUT_MS,
  AGENT_PREVIEW_TOKEN_ENV,
  AgentPreviewCallSchema,
  SILVERHAND_DAEMON_SOCKET_ENV,
  type AgentPreviewResult,
} from '@silverhand/shared';
import { HostClient } from '../client/index.js';
import { PREVIEW_TOOLS, validateBrowserCall } from './tools.js';

export function previewConnection() {
  const token = process.env[AGENT_PREVIEW_TOKEN_ENV];
  const socketPath = process.env[SILVERHAND_DAEMON_SOCKET_ENV];
  return token && socketPath ? { token, socketPath } : null;
}

const message = (text: string, isError = false): CallToolResult => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError } : {}),
});
const errors: Record<Extract<AgentPreviewResult, { kind: 'error' }>['code'], string> = {
  unavailable: 'The Ateam preview tool is unavailable on this runtime.',
  not_authorized:
    'This Inspector reference is no longer available to the current conversation. Use a reference from the open Ateam preview.',
  not_visible: 'The preview is hidden. Show the Web tab in the Ateam right pane to continue.',
  busy: 'The Ateam preview is loading or in use. Read the page again once it is ready.',
  stale_target: 'This target has changed. Read the preview again before clicking.',
  failed: 'The preview operation could not be confirmed. Read the page before retrying a click.',
};

export async function callPreviewTool(
  name: string,
  args: Record<string, unknown>,
  cli: boolean,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  const connection = previewConnection();
  if (!connection) return message(errors.unavailable, true);
  const kind = name.slice('preview_'.length);
  try {
    validateBrowserCall(name, args, PREVIEW_TOOLS);
  } catch (error) {
    return message((error as Error).message, true);
  }
  const input = AgentPreviewCallSchema.safeParse({
    token: connection.token,
    preview: args.preview,
    action: kind === 'click' ? { kind, target: args.target } : { kind },
  });
  if (!input.success) return message('Invalid Inspector reference or click target.', true);
  const client = new HostClient({
    socketPath: connection.socketPath,
    requestTimeoutMs: AGENT_PREVIEW_TIMEOUT_MS + 2_000,
  });
  try {
    signal?.throwIfAborted();
    await client.connect();
    signal?.throwIfAborted();
    const result = await client.call('agent_preview', input.data);
    if (result.kind === 'error') return message(errors[result.code], true);
    if (result.kind !== 'screenshot') return message(JSON.stringify(result));
    if (!cli) return { content: [{ type: 'image', mimeType: 'image/jpeg', data: result.jpeg }] };
    const dir = await mkdtemp(join(tmpdir(), 'done-preview-shot-'));
    const path = join(dir, 'preview.jpg');
    await writeFile(path, Buffer.from(result.jpeg, 'base64'), { mode: 0o600 });
    return message(JSON.stringify({ kind: result.kind, path }));
  } catch {
    return message(errors.failed, true);
  } finally {
    await client.close();
  }
}
