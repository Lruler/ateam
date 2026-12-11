import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  CHROME_RECONNECT,
  chromeHarnessDirectory,
  chromeRelayRequest,
  resolveChromeConnection,
  type ChromeConnection,
} from './chrome-connection.js';
import { BROWSER_HARNESS_VERSION, browserUseEnvironment } from './config.js';
import { claimTab, readBrowserState, withBrowserLock, writeBrowserState } from './coordinator.js';
import { validateBrowserCall } from './tools.js';

export interface HarnessClient {
  callTool(
    input: { name: string; arguments: Record<string, unknown> },
    ...options: any[]
  ): Promise<unknown>;
  close(): Promise<void>;
}
export type HarnessConnector = (env: Record<string, string>) => Promise<HarnessClient>;

async function executable(name: string, env: Record<string, string>): Promise<string | undefined> {
  const candidates = name.includes('/')
    ? [name]
    : [
        join(homedir(), '.local', 'bin', name),
        ...(env.PATH ?? '')
          .split(delimiter)
          .filter(Boolean)
          .map((p) => join(p, name)),
      ];
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      /* next candidate */
    }
  }
  return undefined;
}

async function connectHarness(env: Record<string, string>): Promise<HarnessClient> {
  const override = env.SILVERHAND_BROWSER_USE_COMMAND;
  const installed = await executable(override || 'browser-harness-mcp', env);
  const uvx = installed || override ? undefined : await executable('uvx', env);
  if (!installed && !uvx)
    throw new Error(
      `Browser Use is not installed on the Agent's computer. Install uv, then run: uv tool install --python 3.12 'browser-harness[mcp]==${BROWSER_HARNESS_VERSION}'.`,
    );
  const transport = new StdioClientTransport({
    command: installed || uvx!,
    args: installed
      ? []
      : ['--from', `browser-harness[mcp]==${BROWSER_HARNESS_VERSION}`, 'browser-harness-mcp'],
    env: { ...env, HOME: homedir() },
    stderr: 'pipe',
  });
  // Drain diagnostics, never mix them into MCP stdout or expose browser contents in app logs.
  transport.stderr?.on('data', () => {});
  const client = new Client({ name: 'silverhand-browser-use', version: '1.0.0' });
  try {
    await client.connect(transport, { timeout: 120_000 });
  } catch (err) {
    await transport.close().catch(() => {});
    throw new Error(`Browser Use MCP could not start on this computer: ${String(err)}`);
  }
  return client;
}

/** Upstream serializes tool exceptions as JSON text, sometimes without isError. */
export function harnessValue(result: unknown): unknown {
  const r = result as CallToolResult;
  const block = r.content?.find((c) => c.type === 'text');
  let value: unknown;
  try {
    value = block?.type === 'text' ? JSON.parse(block.text) : undefined;
  } catch {
    throw new Error('Browser Use returned invalid JSON.');
  }
  if (r.isError || (value && typeof value === 'object' && 'error' in value)) {
    const message =
      value && typeof value === 'object' && 'error' in value
        ? String(value.error)
        : 'Browser Use tool failed';
    throw new Error(message);
  }
  return value;
}

export class BrowserUseBridge {
  private client?: HarnessClient;
  private chrome?: ChromeConnection;
  readonly env: Record<string, string>;
  readonly stateDir: string;
  readonly scope: string;
  constructor(
    source = process.env,
    private readonly connect: HarnessConnector = connectHarness,
    private readonly resolveChrome = resolveChromeConnection,
  ) {
    if (!source.SILVERHAND_BROWSER_SCOPE)
      throw new Error(
        "Missing Ateam browser session. Run through the Agent's maestro CLI, or set SILVERHAND_BROWSER_SCOPE for a local diagnostic.",
      );
    this.scope = createHash('sha256').update(source.SILVERHAND_BROWSER_SCOPE).digest('hex');
    this.env = {
      ...browserUseEnvironment(source.SILVERHAND_BROWSER_SCOPE, source),
      ...Object.fromEntries(
        ['BH_HOME', 'BH_RUNTIME_DIR'].filter((k) => source[k]).map((k) => [k, source[k]!]),
      ),
    };
    this.stateDir = join(this.env.BH_RUNTIME_DIR!, 'silverhand-tabs');
  }
  async close(): Promise<void> {
    await this.client?.close();
    this.client = undefined;
  }

  private async release(target: string): Promise<void> {
    if (this.chrome && !(await chromeRelayRequest(this.chrome, 'release', target))) {
      throw new Error(CHROME_RECONNECT);
    }
  }

  private async invoke(
    name: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    this.client ??= await this.connect(
      this.chrome
        ? {
            ...this.env,
            BH_RUNTIME_DIR: chromeHarnessDirectory(this.chrome.token),
            BU_CDP_WS: `ws://127.0.0.1:${this.chrome.port}/${this.chrome.token}/cdp`,
          }
        : this.env,
    );
    try {
      signal?.throwIfAborted();
      return harnessValue(
        await this.client.callTool({ name, arguments: args }, undefined, {
          timeout: 120_000,
          signal,
        }),
      );
    } catch (err) {
      // Kill a timed-out helper before releasing the coordinator lock: otherwise
      // it could execute a delayed click after another session selected its tab.
      await this.close().catch(() => {});
      throw err;
    }
  }
  async call(
    name: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    try {
      validateBrowserCall(name, args);
      const invoke = (tool: string, input: Record<string, unknown> = {}) =>
        this.invoke(tool, input, signal);
      return await withBrowserLock(
        this.stateDir,
        async () => {
          signal?.throwIfAborted();
          const state = await readBrowserState(this.stateDir);
          const chrome = await this.resolveChrome();
          if (chrome?.token !== this.chrome?.token) {
            await this.close();
            this.chrome = chrome;
          }
          if (name === 'browser_release_tab') {
            const tab = state.sessions[this.scope]?.target;
            if (tab) await this.release(tab);
            delete state.sessions[this.scope];
            await writeBrowserState(this.stateDir, state);
            return textResult({ released: true, closed: false });
          }
          let target = state.sessions[this.scope]?.target;
          const opensTab = name === 'browser_new_tab' || (!target && name === 'browser_goto');
          let attachedToTarget = false;
          try {
            if (name === 'browser_list_tabs') return textResult(await invoke(name));
            if (opensTab) {
              // The upstream new_tab helper may reuse the user's about:blank tab. Force a real new tab.
              const created = (await invoke('browser_cdp', {
                method: 'Target.createTarget',
                params: {
                  url: chrome && args.url ? args.url : 'about:blank',
                  background: true,
                  ...(chrome ? { _response_timeout: 20 } : {}),
                },
              })) as { targetId: string };
              if (!created?.targetId) throw new Error('Browser Use did not return a new targetId.');
              target = created.targetId;
            } else if (name === 'browser_switch_tab') {
              target = args.target as string;
            }
            if (!target)
              throw new Error(
                'No tab selected for this session. Use browser_new_tab or browser_list_tabs then browser_switch_tab.',
              );
            claimTab(state, this.scope, target);
            attachedToTarget = true;
            await invoke('browser_switch_tab', { target });
            // Persist ownership before navigation/actions, including when an action returns an error.
            await writeBrowserState(this.stateDir, state);
            if (['browser_new_tab', 'browser_switch_tab', 'browser_goto'].includes(name)) {
              if (!(chrome && opensTab) && name !== 'browser_switch_tab' && args.url) {
                if (chrome) {
                  await invoke('browser_cdp', {
                    method: 'Page.navigate',
                    params: { url: args.url, _response_timeout: 20 },
                  });
                } else {
                  await invoke('browser_goto', { url: args.url });
                }
              }
              // Initialize input delivery to newly created background pages.
              await invoke('browser_screenshot', { max_dim: 1000 });
              return textResult({ targetId: target, page: await invoke('browser_page_info') });
            }
            const result = await invoke(
              name,
              name === 'browser_screenshot'
                ? {
                    ...args,
                    max_dim: args.max_dim ?? 1500,
                    // Upstream's default shot.png is shared and overwritten by the next
                    // session. CLI users need an immutable path they can inspect later.
                    path: join(this.stateDir, `screenshot-${randomUUID()}.png`),
                  }
                : args,
            );
            if (name === 'browser_close_tab') {
              delete state.sessions[this.scope];
              await writeBrowserState(this.stateDir, state);
            }
            if (name === 'browser_screenshot') {
              const screenshot = result as { path: string; size_bytes: number };
              if (screenshot.size_bytes <= 8 * 1024 * 1024) {
                const bytes = await readFile(screenshot.path);
                return {
                  content: [
                    { type: 'text', text: JSON.stringify(result) },
                    { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') },
                  ],
                };
              }
            }
            return textResult(result);
          } catch (error) {
            if (chrome && target && attachedToTarget) {
              await chromeRelayRequest(chrome, 'release', target);
            }
            throw error;
          }
        },
        signal,
      );
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          },
        ],
      };
    }
  }
}

function textResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] };
}
