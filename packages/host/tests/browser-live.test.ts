import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { it, expect } from 'vitest';
import { BrowserRuntime, NativeChrome, ScopedDriver } from '../src/browser-use/browser-runtime.js';

// Opt in after node scripts/stage-agent-browser.mjs. A fresh temporary profile,
// no extensions, synthetic HTTP-only session and no access to the real browser.
it.runIf(process.env.ATEAM_BROWSER_LIVE_TEST === '1' && process.platform === 'darwin')(
  'controls only the selected Chrome page through the bundled driver',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'at-chrome-'));
    const profile = join(home, 'test-profile');
    const writes: string[] = [];
    let views = 0;
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.url === '/signin') {
        res.setHeader('Set-Cookie', 'test=A; Path=/; HttpOnly; SameSite=Lax');
        res.end('<script>location.replace("/work")</script>');
      } else if (req.url === '/switch-account') {
        res.setHeader('Set-Cookie', 'test=B; Path=/; HttpOnly; SameSite=Lax');
        res.end('<header>Account B</header>');
      } else if (req.url === '/work') {
        if (!req.headers.cookie?.includes('test=A')) {
          res.end('<h1>Need login</h1>');
          return;
        }
        views++;
        res.end(`<header>Account A</header><h1>Task ${views}</h1>
        <label>Note<input value="draft-${views}"></label>
        <button onclick="fetch('/save',{method:'POST',body:document.querySelector('input').value}).then(()=>document.querySelector('output').textContent='Saved')">Save</button>
        <output></output>`);
      } else if (req.url === '/save') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          writes.push(body);
          res.end('ok');
        });
      } else res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('missing server port');
    const base = 'http://fixture.example.org:' + addr.port;
    const child = spawn(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      [
        '--headless=new',
        '--user-data-dir=' + profile,
        '--use-mock-keychain',
        '--no-first-run',
        '--no-default-browser-check',
        '--host-resolver-rules=MAP fixture.example.org 127.0.0.1',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-extensions',
        '--no-proxy-server',
        '--remote-debugging-port=0',
        base + '/signin',
      ],
      { env: { HOME: home, PATH: process.env.PATH }, stdio: 'ignore' },
    );
    const chrome = new NativeChrome(profile);
    const runtime = new BrowserRuntime({
      chrome,
      changed() {},
      embedded: async () => {
        throw Error('unexpected public navigation');
      },
      createDriver: (page, allowed) =>
        new ScopedDriver(resolve('../cli/dist/agent-browser/agent-browser'), page, allowed),
    });
    const owner = { runtimeId: 'one', conversationId: 'fixture' };
    const other = { ...owner, runtimeId: 'two' };
    try {
      const deadline = Date.now() + 10000;
      while (!views && Date.now() < deadline) await delay(100);
      expect(views).toBe(1);
      await delay(150);
      const pending = await runtime.run(owner, {
        op: 'start',
        intent: 'interact',
        access: 'current_page',
      });
      expect(pending.status).toBe('connect');
      await chrome.connect();
      const { taskId, controlEpoch } = pending;
      await runtime.panel({ type: 'control', action: 'retry', taskId, controlEpoch });
      const { tabs } = await runtime.panel({ type: 'tabs', taskId, controlEpoch });
      expect(tabs).toHaveLength(1);
      const targetId = tabs![0]!.targetId;
      await runtime.panel({ type: 'bind', taskId, controlEpoch, targetId });
      const first = await runtime.run(owner, { op: 'snapshot', taskId });
      expect(first.snapshot).toContain('draft-1');
      expect(views).toBe(1);
      const second = await runtime.run(other, {
        op: 'start',
        access: 'signed_in',
        url: base + '/work',
        intent: 'read',
        expectedAccount: 'A',
      });
      expect(second.status).toBe('connect');
      expect(views).toBe(1);
      await runtime.panel({
        type: 'control',
        action: 'retry',
        taskId: second.taskId,
        controlEpoch: second.controlEpoch,
      });
      expect(
        (await runtime.run(other, { op: 'snapshot', taskId: second.taskId })).snapshot,
      ).toContain('draft-2');
      const fill = await runtime.run(owner, {
        op: 'act',
        taskId,
        controlEpoch: first.controlEpoch,
        pageVersion: first.pageVersion,
        action: 'fill',
        operationId: 'draft',
        ref: first.snapshot!.match(/textbox.*?ref=(e\d+)/)![1],
        text: 'First',
      });
      expect(fill.snapshot).toContain('First');
      expect(
        (await runtime.run(other, { op: 'snapshot', taskId: second.taskId })).snapshot,
      ).toContain('draft-2');
      const save = {
        op: 'act',
        taskId,
        controlEpoch: fill.controlEpoch,
        pageVersion: fill.pageVersion,
        action: 'click',
        ref: fill.snapshot!.match(/button.*?ref=(e\d+)/)![1],
        operationId: 'save',
        expectText: 'Saved',
      } as const;
      expect((await runtime.run(owner, save)).effect).toBe('confirmed');
      expect((await runtime.run(owner, save)).duplicate).toBe(true);
      expect(writes).toEqual(['First']);
      await runtime.run(owner, { op: 'finish', taskId });
      expect((await chrome.tabs()).some((tab) => tab.targetId === targetId)).toBe(true);
      const wrong = await runtime.run(owner, {
        op: 'start',
        access: 'signed_in',
        url: base + '/work',
        intent: 'interact',
        expectedAccount: 'B',
      });
      expect(wrong.status).toBe('connect');
      await runtime.panel({
        type: 'control',
        action: 'retry',
        taskId: wrong.taskId,
        controlEpoch: wrong.controlEpoch,
      });
      const mismatch = await runtime.run(owner, { op: 'snapshot', taskId: wrong.taskId });
      expect(mismatch.status).toBe('verify');
      expect(mismatch.snapshot).toBeUndefined();
      const again = await runtime.run(other, {
        op: 'start',
        access: 'signed_in',
        url: base + '/work',
        intent: 'read',
        expectedAccount: 'A',
      });
      expect(again.snapshot).toContain('Account A');
      const switcher = await chrome.page(base + '/switch-account', undefined, () => {});
      await delay(100);
      const changed = await runtime.run(other, { op: 'snapshot', taskId: again.taskId });
      expect(changed.status).toBe('verify');
      expect(changed.snapshot).toBeUndefined();
      await switcher.dispose(false);
      chrome.disconnect();
      const lost = await runtime.run(other, { op: 'snapshot', taskId: second.taskId });
      expect(lost.status).toBe('disconnected');
      expect(lost.snapshot).toBeUndefined();
    } finally {
      await runtime.reset();
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit');
        child.kill();
        await exit;
      }
      server.closeAllConnections();
      server.close();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  45000,
);
