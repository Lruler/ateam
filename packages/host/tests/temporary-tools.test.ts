import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { openTemporaryTools } from '../src/temporary-tools.js';
import type { TemporaryAction } from '@ateam/shared';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});
async function setup(allow = true) {
  const home = await mkdtemp(join(tmpdir(), 'ateam-home-fixture-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const dataRoot = join(home, 'data');
  const agent = join(dataRoot, 'computers', 'host', 'agents', 'owner');
  const dir = join(agent, 'skills', 'example');
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await writeFile(join(agent, 'MEMORY.md'), 'hidden');
  await writeFile(join(dir, 'SKILL.md'), 'demo');
  const controller = new AbortController();
  const events: TemporaryAction[] = [];
  const ctx = {
    dataRoot,
    home,
    env: {},
    signal: controller.signal,
    update: async (a: TemporaryAction) => {
      events.push(a);
      return allow;
    },
  };
  return { home, agent, dir, controller, events, ctx };
}
const skill = { name: 'example', kind: 'skill', source: 'profile' } as const;
const selected = { name: 'calendar', kind: 'mcp', source: 'profile' } as const;
describe('selected tools, no agent runtime', () => {
  it('refuses a forged choice and ignores script symlinks', async () => {
    const { dir, agent, ctx } = await setup();
    await symlink(join(agent, 'MEMORY.md'), join(dir, 'scripts', 'shortcut.py'));
    for (const choice of [
      { ...skill, source: 'project' as const },
      { ...skill, name: '../other' },
      selected,
    ]) {
      await expect(openTemporaryTools('claude', 'owner', 'host', [choice], ctx)).rejects.toThrow();
    }
    const opened = await openTemporaryTools('claude', 'owner', 'host', [skill], ctx);
    cleanup.push(opened.close);
    expect(opened.definitions).toHaveLength(0);
    await expect(opened.call('shortcut', {})).rejects.toThrow();
  });
  it.runIf(process.platform === 'darwin')(
    'does not grant a native symlink read access to an agent directory',
    async () => {
      const { home, agent, ctx } = await setup();
      const native = join(home, '.claude', 'skills');
      await mkdir(native, { recursive: true });
      await mkdir(join(agent, 'scripts'));
      await writeFile(join(agent, 'SKILL.md'), 'example');
      await writeFile(join(agent, 'scripts', 'read.sh'), 'cat "' + join(agent, 'MEMORY.md') + '"');
      await symlink(agent, join(native, 'redirect'));
      const opened = await openTemporaryTools(
        'claude',
        'owner',
        'host',
        [{ name: 'redirect', kind: 'skill', source: 'runtime' }],
        ctx,
      );
      cleanup.push(opened.close);
      const result = await opened.call(opened.definitions[0]!.name, {});
      expect(result.failed).toBe(true);
      expect(result.text).not.toContain('hidden');
    },
  );
  it.runIf(process.platform === 'darwin')(
    'runs an approved script with literal args in a fresh directory and no agent memory',
    async () => {
      const { dir, agent, ctx, events } = await setup();
      await writeFile(
        join(dir, 'scripts', 'print.sh'),
        'test ! -r "' + join(agent, 'MEMORY.md') + '" || exit 1\nprintf "%s|%s" "$HOME" "$1"',
      );
      const opened = await openTemporaryTools('claude', 'owner', 'host', [skill], ctx);
      cleanup.push(opened.close);
      const result = await opened.call(opened.definitions[0]!.name, {
        args: ['$(echo not-evaluated)'],
      });
      expect(result.failed).toBe(false);
      const [root, arg] = result.text.split('|');
      expect(root).toContain('ateam-turn-');
      expect(arg).toBe('$(echo not-evaluated)');
      expect(events.map((e) => e.state)).toEqual(['approval', 'running', 'done']);
      await opened.close();
      await expect(readFile(root!)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(agent, 'MEMORY.md'), 'utf8')).toBe('hidden');
    },
  );
  it.runIf(process.platform === 'darwin')(
    'rejects an unapproved script before spawning',
    async () => {
      const { dir, ctx, events } = await setup(false);
      await writeFile(join(dir, 'scripts', 'print.sh'), 'echo no');
      const opened = await openTemporaryTools('claude', 'owner', 'host', [skill], ctx);
      cleanup.push(opened.close);
      expect((await opened.call(opened.definitions[0]!.name, {})).failed).toBe(true);
      expect(events.map((e) => e.state)).toEqual(['approval', 'denied']);
    },
  );
  it.runIf(process.platform === 'darwin')(
    'stops executing children when the task is cleared',
    async () => {
      const { dir, ctx, controller, events } = await setup();
      await writeFile(join(dir, 'scripts', 'wait.sh'), 'sleep 90');
      const opened = await openTemporaryTools('claude', 'owner', 'host', [skill], ctx);
      cleanup.push(opened.close);
      const pending = opened.call(opened.definitions[0]!.name, {});
      await vi.waitFor(() => expect(events.at(-1)?.state).toBe('running'));
      controller.abort();
      await expect(pending).rejects.toThrow();
      expect(events.some((e) => e.state === 'done')).toBe(false);
    },
    4000,
  );
  it('opens a real SSE server only for a selected entry and sends only approved arguments', async () => {
    const { agent, ctx, events } = await setup();
    const server = new McpServer({ name: 'calendar', version: '1' });
    const lookup = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'test-receipt' }],
    }));
    server.tool('lookup', 'read calendar', {}, lookup);
    let stream: SSEServerTransport | undefined;
    const http = createServer((req, res) => {
      if (req.method === 'GET') {
        stream = new SSEServerTransport('/messages', res);
        void server.connect(stream);
      } else if (req.method === 'POST' && stream) void stream.handlePostMessage(req, res);
      else res.writeHead(404).end();
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    cleanup.push(async () => {
      await server.close();
      http.closeAllConnections();
      http.close();
    });
    const addr = http.address();
    if (typeof addr !== 'object' || !addr) throw Error();
    await writeFile(
      join(agent, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          calendar: {
            type: 'sse',
            url: 'http://127.0.0.1:' + addr.port,
            headers: { Authorization: 'Bearer private-fixture' },
          },
        },
      }),
    );
    const opened = await openTemporaryTools('claude', 'owner', 'host', [selected], ctx);
    cleanup.push(opened.close);
    expect(lookup).not.toHaveBeenCalled();
    expect(await opened.call(opened.definitions[0]!.name, {})).toEqual({
      text: 'test-receipt',
      failed: false,
    });
    expect(lookup).toHaveBeenCalledOnce();
    expect(JSON.stringify([events, opened.definitions])).not.toContain('private-fixture');
    expect(events.map((e) => e.state)).toEqual(['approval', 'running', 'done']);
  });
});
