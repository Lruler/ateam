import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  AGENT_PREVIEW_TIMEOUT_MS,
  canWaitForBrowser,
  AGENT_PREVIEW_TOKEN_ENV,
  AgentPreviewCallSchema,
  ATEAM_DAEMON_SOCKET_ENV,
  type AgentPreviewResult,
} from '@ateam/shared';
import { HostClient } from '../client/index.js';
import { PREVIEW_TOOLS, TASK_TOOLS, validateBrowserCall } from './tools.js';

export function previewConnection() {
  const token = process.env[AGENT_PREVIEW_TOKEN_ENV];
  const socketPath = process.env[ATEAM_DAEMON_SOCKET_ENV];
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
  const browser = name.startsWith('browser_');
  const kind = name.slice('preview_'.length);
  try {
    validateBrowserCall(name, args, browser ? TASK_TOOLS : PREVIEW_TOOLS);
  } catch (error) {
    return message((error as Error).message, true);
  }
  const input = AgentPreviewCallSchema.safeParse({
    token: connection.token,
    preview: browser ? (name === 'browser_start' ? randomUUID() : args.taskId) : args.preview,
    action: browser
      ? { kind: 'browser', command: { ...args, op: name.slice(8) } }
      : kind === 'click'
        ? { kind, target: args.target }
        : { kind },
  });
  if (!input.success)
    return message(
      browser ? 'Invalid browser task arguments.' : 'Invalid Inspector reference or click target.',
      true,
    );
  const client = new HostClient({
    socketPath: connection.socketPath,
    requestTimeoutMs: AGENT_PREVIEW_TIMEOUT_MS + 2_000,
  });
  try {
    signal?.throwIfAborted();
    await client.connect();
    signal?.throwIfAborted();
    let result = await client.call('agent_preview', input.data);
    // A short permission or sign-in should not end the agent turn. Each desktop
    // request is bounded independently and only a read-only resume is ever sent.
    if (['browser_start', 'browser_handoff', 'browser_resume'].includes(name)) {
      const deadline = Date.now() + (name === 'browser_start' ? 24000 : 30000);
      for (let attempt = 0; attempt < 4 && result.kind === 'browser'; attempt++) {
        const { taskId } = result.result;
        const remaining = deadline - Date.now();
        if (remaining <= 0 || !canWaitForBrowser(result.result)) break;
        signal?.throwIfAborted();
        result = await client.call('agent_preview', {
          token: input.data.token,
          preview: taskId,
          action: {
            kind: 'browser',
            command: { op: 'resume', taskId, waitMs: Math.min(8000, remaining) },
          },
        });
      }
      signal?.throwIfAborted();
    }
    if (browser) {
      if (result.kind === 'browser') {
        const { jpeg, ...state } = result.result;
        if (!jpeg) return message(JSON.stringify(state));
        if (name !== 'browser_screenshot' || state.owner !== 'agent' || state.status !== 'ready')
          return message(errors.failed, true);
        if (!cli)
          return {
            content: [
              { type: 'text', text: JSON.stringify(state) },
              { type: 'image', mimeType: 'image/jpeg', data: jpeg },
            ],
          };
        const dir = await mkdtemp(join(tmpdir(), 'ateam-browser-shot-'));
        const path = join(dir, 'page.jpg');
        await writeFile(path, Buffer.from(jpeg, 'base64'), { mode: 0o600 });
        return message(JSON.stringify({ ...state, path }));
      }
      return message(
        'Task unavailable or expired for this conversation. Do not repeat a write.',
        true,
      );
    }
    if (result.kind === 'error') return message(errors[result.code], true);
    if (result.kind !== 'screenshot') return message(JSON.stringify(result));
    if (!cli) return { content: [{ type: 'image', mimeType: 'image/jpeg', data: result.jpeg }] };
    const dir = await mkdtemp(join(tmpdir(), 'ateam-preview-shot-'));
    const path = join(dir, 'preview.jpg');
    await writeFile(path, Buffer.from(result.jpeg, 'base64'), { mode: 0o600 });
    return message(JSON.stringify({ kind: result.kind, path }));
  } catch {
    return message(
      browser
        ? 'Browser result unknown. Inspect the original task, never repeat a write.'
        : errors.failed,
      true,
    );
  } finally {
    await client.close();
  }
}
