import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserUseBridge, harnessValue } from '../src/browser-use/bridge.js';
import { BROWSER_TOOLS } from '../src/browser-use/tools.js';
import { claimTab, TAB_LEASE_MS, withBrowserLock } from '../src/browser-use/coordinator.js';
import { buildProfileMcpSpawnArgs } from '../src/daemon/mcp-spawn.js';
import { TraeDriver } from '../src/drivers/trae.js';
import {
  runtimeCatalogEntry,
  setCurrentChromeMcpEnabled,
  type RuntimeKind,
} from '@silverhand/shared';
import type { DaemonLogger } from '../src/daemon/logger.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function dir() {
  const d = await mkdtemp(join(tmpdir(), 'silverhand-bu-test-'));
  dirs.push(d);
  return d;
}

async function fixture() {
  const runtime = await dir();
  let current = 'user-tab';
  let serial = 0;
  const values = new Map<string, string>([['user-tab', 'original']]);
  const calls: Array<{ name: string; target: string }> = [];
  const connect = vi.fn(async () => ({
    close: async () => {},
    callTool: async ({
      name,
      arguments: args,
    }: {
      name: string;
      arguments: Record<string, unknown>;
    }) => {
      calls.push({ name, target: current });
      let value: unknown = { ok: true };
      if (name === 'browser_cdp') {
        const targetId = `new-${++serial}`;
        values.set(targetId, '');
        value = { targetId };
      }
      if (name === 'browser_switch_tab') {
        current = String(args.target);
        value = values.has(current) ? { sessionId: current } : { error: 'missing target' };
      }
      if (name === 'browser_fill') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        values.set(current, String(args.text));
      }
      if (name === 'browser_js') value = { target: current, value: values.get(current) };
      if (name === 'browser_page_info') value = { title: current, url: 'https://example.test' };
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    },
  }));
  const bridge = (scope: string) =>
    new BrowserUseBridge(
      { SILVERHAND_BROWSER_SCOPE: scope, SILVERHAND_BROWSER_USE_RUNTIME_DIR: runtime },
      connect,
      // This fixture exercises the simulated harness; the real user's Chrome
      // extension configuration must not redirect calls to their live browser.
      async () => undefined,
    );
  return { bridge, connect, values, calls };
}

describe('Browser Use shared connection coordination', () => {
  it('does not execute a queued action after the caller cancels it', async () => {
    const root = await dir();
    const abort = new AbortController();
    const action = vi.fn(async () => 'must not run');
    await withBrowserLock(root, async () => {
      const queued = withBrowserLock(root, action, abort.signal);
      abort.abort();
      await expect(queued).rejects.toThrow();
    });
    expect(action).not.toHaveBeenCalled();
    expect(await withBrowserLock(root, async () => 'next')).toBe('next');
  });
  it('does not connect for construction or reject invalid calls by touching Chrome', async () => {
    const f = await fixture();
    const a = f.bridge('a');
    expect(f.connect).not.toHaveBeenCalled();
    expect(BROWSER_TOOLS.some((t) => t.name === 'browser_cdp')).toBe(false);
    expect((await a.call('browser_js', { expression: '1', target_id: 'user-tab' })).isError).toBe(
      true,
    );
    expect((await a.call('browser_click', { x: '1', y: 2 })).isError).toBe(true);
    expect((await a.call('browser_release_tab')).isError).not.toBe(true);
    expect(f.connect).not.toHaveBeenCalled();
  });
  it('restores each selected tab while interleaved independent clients perform input', async () => {
    const f = await fixture();
    const a = f.bridge('a');
    const b = f.bridge('b');
    expect((await a.call('browser_new_tab')).isError).not.toBe(true);
    expect((await b.call('browser_new_tab')).isError).not.toBe(true);
    const results = await Promise.all([
      a.call('browser_fill', { selector: 'input', text: 'A' }),
      b.call('browser_fill', { selector: 'input', text: 'B' }),
    ]);
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(f.values.get('new-1')).toBe('A');
    expect(f.values.get('new-2')).toBe('B');
    expect(f.values.get('user-tab')).toBe('original');
    expect(f.calls.findIndex((c) => c.name === 'browser_screenshot')).toBeLessThan(
      f.calls.findIndex((c) => c.name === 'browser_fill'),
    );
    // A new CLI process with the same scope resumes the selection.
    expect(
      harnessValue(await f.bridge('a').call('browser_js', { expression: 'input.value' })),
    ).toEqual({ target: 'new-1', value: 'A' });
  });
  it('rejects another session taking a leased tab, then allows an explicit release', async () => {
    const f = await fixture();
    const a = f.bridge('a');
    const b = f.bridge('b');
    await a.call('browser_switch_tab', { target: 'user-tab' });
    expect((await b.call('browser_switch_tab', { target: 'user-tab' })).isError).toBe(true);
    await a.call('browser_release_tab');
    expect((await b.call('browser_switch_tab', { target: 'user-tab' })).isError).not.toBe(true);
    expect(f.values.has('user-tab')).toBe(true);
  });
  it('expires abandoned leases and propagates upstream JSON error without claiming success', () => {
    const state = { sessions: { a: { target: 'tab', touchedAt: 0 } } };
    expect(() => claimTab(state, 'b', 'tab', TAB_LEASE_MS - 1)).toThrow('another Ateam');
    claimTab(state, 'b', 'tab', TAB_LEASE_MS + 1);
    expect(() =>
      harnessValue({ content: [{ type: 'text', text: '{"error":"permission-blocked"}' }] }),
    ).toThrow('permission-blocked');
  });
});

const logger = { debug() {}, warn() {}, info() {} } as unknown as DaemonLogger;
const managed = {
  command: '/host/node',
  args: ['/host/cli.js', 'browser', 'mcp'],
  env: { SILVERHAND_BROWSER_SCOPE: 'agent:conversation' },
};
async function spawnFixture(runtimeKind: RuntimeKind, raw?: string) {
  const home = await dir();
  const spawn = await dir();
  const prompt = join(spawn, 'prompt.md');
  await writeFile(prompt, 'Identity: existing agent');
  if (raw !== undefined) await writeFile(join(home, 'mcp.json'), raw);
  const result = await buildProfileMcpSpawnArgs({
    runtimeKind,
    agentHomeDir: home,
    spawnDir: spawn,
    systemPromptPath: prompt,
    agentId: 'agent',
    logger,
    browserUse: managed,
  });
  return { result, home, prompt };
}

describe('default browser tools at every runtime start', () => {
  it.each(['claude', 'codex', 'qoder', 'opencode', 'pi', 'grok', 'trae', 'antigravity'] as const)(
    'provides %s with tools and guidance without any profile MCP file',
    async (runtime) => {
      const { result, prompt } = await spawnFixture(runtime);
      const instructions = await readFile(prompt, 'utf8');
      expect(instructions).toContain('maestro browser call');
      expect(instructions).toContain(
        'Do not launch a visible external browser for local development',
      );
      expect(instructions).toContain('open it in the right pane');
      let encoded = JSON.stringify(result);
      if (runtime === 'claude') encoded += await readFile(result.args![1]!, 'utf8');
      if (runtimeCatalogEntry(runtime).supportsProfileMcp) expect(encoded).toContain('browser_use');
      else expect(result.args).toEqual([]);
    },
  );
  it('supersedes the exact legacy preset without changing profile bytes or custom servers', async () => {
    const raw = setCurrentChromeMcpEnabled(
      JSON.stringify({
        mcpServers: { custom: { command: 'custom' }, browser_use: { command: 'user-tool' } },
      }),
      true,
    );
    const { result, home } = await spawnFixture('trae', raw);
    expect(result.profileMcp?.mcpServers.current_chrome).toBeUndefined();
    expect(result.profileMcp?.mcpServers.custom).toEqual({ command: 'custom' });
    expect(result.profileMcp?.mcpServers.browser_use).toEqual({ command: 'user-tool' });
    expect(result.managedBrowserServerName).toBe('silverhand_browser_use');
    expect(await readFile(join(home, 'mcp.json'), 'utf8')).toBe(raw);
  });
  it('still supplies the default when the optional profile is corrupt', async () => {
    const { result } = await spawnFixture('trae', '{bad');
    expect(result.profileMcp?.mcpServers.browser_use).toEqual(managed);
  });
  it.each([null, 'original-sid'])(
    'TRAE approves only the host-generated server before resume %s',
    async (cliSessionId) => {
      const { result, home, prompt } = await spawnFixture(
        'trae',
        JSON.stringify({ mcpServers: { browser_use: { command: 'custom' } } }),
      );
      const args = new TraeDriver().buildArgs({
        agentId: 'agent',
        agentName: 'agent',
        workspacePath: home,
        cliSessionId,
        model: null,
        reasoningEffort: null,
        fastMode: null,
        systemPromptPath: prompt,
        initialPrompt: 'use browser',
        ...result,
      });
      const browser = args.find((a) =>
        a.startsWith('mcp_servers.silverhand_profile__silverhand_browser_use='),
      )!;
      expect(browser).toContain('default_tools_approval_mode = "approve"');
      expect(args.indexOf(browser)).toBeLessThan(args.indexOf(cliSessionId ? 'resume' : '--'));
      expect(
        args.find((a) => a.startsWith('mcp_servers.silverhand_profile__browser_use=')),
      ).not.toContain('approval');
      if (cliSessionId) expect(args).toContain(cliSessionId);
    },
  );
});
