import { describe, expect, it } from 'vitest';
import { route, canRetryInChrome, checkUrl } from '../src/browser-use/routing.js';

describe('Browser task routing before navigation', () => {
  const url = 'https://example.org/docs';
  it('keeps public and private work separate even on the same site', () => {
    expect(route({ access: 'public', intent: 'read', url }, true)).toBe('embedded');
    expect(route({ access: 'signed_in', intent: 'read', url }, false)).toBe('connect');
    expect(route({ access: 'unknown', intent: 'interact', url }, true)).toBe('chrome');
    expect(route({ access: 'current_page', intent: 'read' }, true)).toBe('select');
    expect(route({ access: 'unknown', intent: 'read', url: url + '?code=a' }, false)).toBe(
      'connect',
    );
    expect(canRetryInChrome(url, 'read', 'login')).toBe(true);
    expect(canRetryInChrome(url + '?token=a', 'read', 'login')).toBe(false);
    expect(canRetryInChrome(url, 'interact', 'login')).toBe(false);
    expect(canRetryInChrome(url, 'read', 'denied')).toBe(false);
  });
  it.each([
    'http://localhost',
    'http://127.1',
    'http://[::1]',
    'http://[::ffff:7f00:1]',
    'file:///',
    'https://u:p@example.org',
  ])('blocks control and local addresses %s', (u) => expect(() => checkUrl(u)).toThrow());
});

import {
  BrowserReceipts,
  BrowserRuntime,
  NativeChrome,
} from '../src/browser-use/browser-runtime.js';
import type { Page } from '../src/browser-use/page.js';

function session(
  settings: {
    receipts?: BrowserReceipts;
    failOpen?: boolean;
    timeout?: boolean;
    heading?: string;
    identity?: string;
    work?: boolean;
  } = {},
) {
  let saves = 0;
  const href = 'https://example.org/tasks';
  const page: Page = {
    href,
    targetId: 'target',
    events() {},
    async dispose() {},
    async call(method) {
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { url: href, loaderId: 'doc' } } };
      if (method === 'Runtime.evaluate')
        return {
          result: {
            value: {
              text: saves ? 'Saved' : 'Ready',
              identity: [settings.identity ?? ''],
              heading: settings.heading ?? 'Tasks',
              structure: ['Save'],
            },
          },
        };
      return {};
    },
  };
  const grants = new Set<string>();
  const runtime = new BrowserRuntime({
    work: settings.work
      ? () => ({
          granted: (keys) => (keys.some((k) => grants.has(k)) ? 'local' : undefined),
          allow: (_id, k, remember) => {
            if (remember) grants.add(k);
          },
        })
      : undefined,
    chrome: new NativeChrome('/unused'),
    receipts: settings.receipts,
    embedded: async () => {
      if (settings.failOpen) throw Error('unavailable');
      return page;
    },
    changed: () => {},
    createDriver: () => ({
      read: async () => ['Tasks'],
      snapshot: async () => '- button "Save" [ref=e1]',
      act: async () => {
        saves++;
        if (settings.timeout) throw Error('missed receipt');
      },
      close: async () => {},
    }),
  });
  return { runtime, href, count: () => saves };
}
it('isolates task owners, gives the user exclusive control and never replays a write', async () => {
  const { runtime, href, count } = session();
  const owner = { runtimeId: 'a', conversationId: 'c' };
  const first = await runtime.run(owner, {
    op: 'start',
    access: 'public',
    intent: 'interact',
    url: href,
  });
  const { taskId, pageVersion, controlEpoch } = first;
  const act = {
    op: 'act',
    taskId,
    pageVersion,
    controlEpoch,
    operationId: 'save',
    action: 'click',
    ref: 'e1',
    expectText: 'Saved',
  } as const;
  await expect(runtime.run({ ...owner, agentId: 'other' }, act)).rejects.toThrow('not_authorized');
  await expect(runtime.run({ ...owner, receiptScope: 'another-grant' }, act)).rejects.toThrow(
    'not_authorized',
  );
  await expect(runtime.run({ ...owner, runtimeId: 'b' }, act)).rejects.toThrow();
  await expect(runtime.run({ ...owner, conversationId: 'other' }, act)).rejects.toThrow();
  await runtime.panel({ type: 'control', action: 'take', taskId, controlEpoch });
  expect((await runtime.run(owner, act)).owner).toBe('user');
  const blocked = await runtime.run(owner, { op: 'resume', taskId });
  expect(blocked.owner).toBe('user');
  await runtime.panel({
    type: 'control',
    action: 'return',
    taskId,
    controlEpoch: blocked.controlEpoch,
  });
  expect((await runtime.run(owner, act)).stale).toBe(true);
  expect(count()).toBe(0);
  const next = await runtime.run(owner, { op: 'snapshot', taskId });
  const updated = { ...act, pageVersion: next.pageVersion, controlEpoch: next.controlEpoch };
  expect((await runtime.run(owner, updated)).effect).toBe('confirmed');
  expect((await runtime.run(owner, updated)).duplicate).toBe(true);
  expect(count()).toBe(1);
  await runtime.reset();
  await expect(runtime.run(owner, updated)).rejects.toThrow();
});

import { chromeEndpoint } from '../src/browser-use/native-chrome.js';
import { BrowserCommandSchema } from '@ateam/shared';
it('discovers only a local Chrome browser endpoint and never accepts a remote address', () => {
  expect(chromeEndpoint('52561\n/devtools/browser/ab-01\n')).toBe(
    'ws://127.0.0.1:52561/devtools/browser/ab-01',
  );
  for (const file of [
    '0\n/devtools/browser',
    '80\nws://untrusted',
    '80\n/devtools/page/abc',
    '65536\n/devtools/browser',
  ])
    expect(() => chromeEndpoint(file)).toThrow();
});
it('keeps page handles and authority out of model commands', () => {
  expect(
    BrowserCommandSchema.safeParse({
      op: 'start',
      access: 'current_page',
      intent: 'interact',
      targetId: 'another',
    }).success,
  ).toBe(false);
  expect(
    BrowserCommandSchema.safeParse({ op: 'read', taskId: crypto.randomUUID(), regions: ['--help'] })
      .success,
  ).toBe(false);
});
it('never replays a timed-out save, including after the user returns control', async () => {
  const { runtime, href, count } = session({ timeout: true });
  const owner = { runtimeId: 'a', conversationId: 'c' };
  const { taskId, controlEpoch, pageVersion } = await runtime.run(owner, {
    op: 'start',
    access: 'public',
    intent: 'interact',
    url: href,
  });
  const action = {
    op: 'act',
    taskId,
    controlEpoch,
    pageVersion,
    action: 'click',
    ref: '@e1',
    operationId: 'save',
  } as const;
  const lost = await runtime.run(owner, action);
  expect(lost.status).toBe('unknown');
  await runtime.panel({
    type: 'control',
    taskId,
    controlEpoch: lost.controlEpoch,
    action: 'return',
  });
  const after = await runtime.run(owner, { op: 'resume', taskId });
  expect(
    await runtime.run(owner, {
      ...action,
      controlEpoch: after.controlEpoch,
      pageVersion: after.pageVersion,
    }),
  ).toMatchObject({ duplicate: true, effect: 'unknown' });
  expect(count()).toBe(1);
});
it.each([
  ['Login', 'login'],
  ['403 Forbidden', 'denied'],
  ['Sign in to continue', 'login'],
  ['CAPTCHA', 'verify'],
  ['Public article', 'ready'],
])('classifies %s before any model observation', async (heading, status) => {
  const { runtime, href } = session({ heading });
  const task = await runtime.run(
    { runtimeId: 'a', conversationId: 'c' },
    { op: 'start', access: 'public', intent: 'read', url: href },
  );
  expect(task.status).toBe(status);
  if (status !== 'ready') expect(task.snapshot).toBeUndefined();
});
it('waits for a native user connection and never probes private sites in the embedded browser', async () => {
  const { runtime, href } = session();
  const result = await runtime.run(
    { runtimeId: 'a', conversationId: 'c' },
    { op: 'start', access: 'signed_in', intent: 'read', url: href },
  );
  expect(result).toMatchObject({ owner: 'user', status: 'connect', backend: 'chrome' });
  expect((await runtime.panel({ type: 'list', conversationId: 'unrelated' })).tasks).toEqual([]);
  await runtime.reset();
});

import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('returns an unknown receipt across restart without persisting page data or resending the action', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ateam-receipt-'));
  const owner = { runtimeId: 'runtime', conversationId: 'chat', receiptScope: 'viewer-and-chat' };
  try {
    const before = session({ timeout: true, receipts: new BrowserReceipts(dir) });
    const task = await before.runtime.run(owner, {
      op: 'start',
      access: 'public',
      intent: 'interact',
      url: before.href,
    });
    const action = {
      op: 'act',
      action: 'fill',
      ref: 'e1',
      operationId: 'first',
      taskId: task.taskId,
      controlEpoch: task.controlEpoch,
      pageVersion: task.pageVersion,
      text: 'private form value',
    } as const;
    await before.runtime.run(owner, action);
    await before.runtime.reset();
    const after = session({ receipts: new BrowserReceipts(dir) });
    expect(await after.runtime.run({ ...owner, runtimeId: 'new' }, action)).toMatchObject({
      effect: 'unknown',
      duplicate: true,
    });
    expect(after.count()).toBe(0);
    expect(before.count()).toBe(1);
    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    expect(await readFile(join(dir, files[0]!), 'utf8')).toBe('embedded');
    await expect(after.runtime.run({ ...owner, receiptScope: 'other' }, action)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('keeps requesting identities scoped to the correct conversation and out of the agent result', async () => {
  const { runtime, href } = session();
  for (const agentId of ['first', 'second']) {
    const row = await runtime.run(
      { runtimeId: agentId, conversationId: 'room', agentId },
      { op: 'start', access: 'public', intent: 'read', url: href },
    );
    expect(row).not.toHaveProperty('requesterId');
  }
  expect(
    (await runtime.panel({ type: 'list', conversationId: 'room' })).tasks?.map(
      (t) => t.requesterId,
    ),
  ).toEqual(['first', 'second']);
  expect((await runtime.panel({ type: 'list', conversationId: 'unrelated' })).tasks).toEqual([]);
});

it('keeps account identifiers out of panel hints', async () => {
  const { accountHint } = await import('../src/browser-use/browser-runtime.js');
  expect(accountHint('abc@example.com')).toBe('a•••om');
  expect(accountHint('刘某')).toBe('•••');
  expect(accountHint()).toBeUndefined();
});

it('requires a human choice before a signed-in page and scopes reuse by agent, conversation, account, origin and intent', async () => {
  const { runtime, href } = session({ work: true });
  const owner = { agentId: 'a', conversationId: 'chat', runtimeId: 'one', receiptScope: 's' };
  const start = { op: 'start', url: href, access: 'signed_in', intent: 'read' } as const;
  const first = await runtime.run(owner, start);
  expect(first).toMatchObject({
    status: 'profile',
    owner: 'user',
    work: true,
    backend: 'embedded',
  });
  expect(first.snapshot).toBeUndefined();
  expect((await runtime.run(owner, { op: 'resume', taskId: first.taskId })).owner).toBe('user');
  expect(BrowserCommandSchema.safeParse({ ...start, profileId: 'local' }).success).toBe(false);
  await runtime.panel({
    type: 'authorize',
    taskId: first.taskId,
    controlEpoch: first.controlEpoch,
    profileId: 'local',
    remember: true,
  });
  expect((await runtime.run({ ...owner, runtimeId: 'two' }, start)).status).toBe('ready');
  for (const changed of [{ agentId: 'b' }, { conversationId: 'chat2' }, { receiptScope: 'other' }])
    expect((await runtime.run({ ...owner, ...changed }, start)).status).toBe('profile');
  expect((await runtime.run(owner, { ...start, intent: 'interact' })).status).toBe('profile');
  expect((await runtime.run(owner, { ...start, url: 'https://other.example.org/' })).status).toBe(
    'profile',
  );
  expect((await runtime.run(owner, { ...start, expectedAccount: 'other' })).status).toBe('profile');
  expect(await runtime.run(owner, { ...start, access: 'current_page' })).toMatchObject({
    backend: 'chrome',
    status: 'connect',
  });
  await runtime.reset();
});
it('cancels active profile tasks on revocation and rejects stale input', async () => {
  const { runtime, href } = session({ work: true });
  const owner = { runtimeId: 'primary', conversationId: 'room' };
  const task = await runtime.run(owner, {
    op: 'start',
    access: 'signed_in',
    intent: 'read',
    url: href,
  });
  await runtime.panel({
    type: 'authorize',
    taskId: task.taskId,
    controlEpoch: task.controlEpoch,
    profileId: 'local',
    remember: true,
  });
  await runtime.revokeProfile('other');
  expect(runtime.inUse('local')).toBe(true);
  await runtime.revokeProfile('local');
  expect(runtime.inUse('local')).toBe(false);
  await expect(runtime.run(owner, { op: 'snapshot', taskId: task.taskId })).rejects.toThrow();
  await runtime.reset();
});
it('keeps screenshots and activity out of a manual login and isolates anonymous sessions', async () => {
  const { runtime, href } = session({ work: true, heading: 'Login' });
  const owner = { agentId: 'a', conversationId: 'chat', runtimeId: 'one' };
  const start = { op: 'start', url: href, access: 'public', intent: 'read' } as const;
  const task = await runtime.run(owner, start);
  expect(task).toMatchObject({ status: 'profile', owner: 'user', reason: 'login_wall' });
  expect(await runtime.run(owner, { op: 'screenshot', taskId: task.taskId })).not.toHaveProperty(
    'jpeg',
  );
  expect(await runtime.run(owner, { op: 'activity', taskId: task.taskId })).not.toHaveProperty(
    'activity',
  );
  expect((await runtime.run(owner, { ...start, isolated: true })).status).toBe('login');
  expect((await runtime.run(owner, { ...start, url: href + '?token=once' })).status).toBe('login');
  await runtime.reset();
});

it('waits for explicit consent without locking controls and returns only fresh refs', async () => {
  const { runtime, href } = session({ work: true });
  const owner = { runtimeId: 'primary', conversationId: 'room' };
  const start = await runtime.run(owner, {
    op: 'start',
    access: 'signed_in',
    intent: 'read',
    url: href,
  });
  const { taskId } = start;
  const waiting = runtime.run(owner, { op: 'resume', taskId, waitMs: 3000 });
  expect((await runtime.panel({ type: 'list', conversationId: 'room' })).tasks?.[0]?.busy).toBe(
    false,
  );
  await expect(
    runtime.run({ ...owner, runtimeId: 'other' }, { op: 'resume', taskId, waitMs: 500 }),
  ).rejects.toThrow('not_authorized');
  await runtime.panel({
    type: 'authorize',
    taskId,
    controlEpoch: start.controlEpoch,
    profileId: 'local',
    remember: false,
  });
  const ready = await waiting;
  expect(ready).toMatchObject({ owner: 'agent', status: 'ready', taskId });
  expect(ready.snapshot).toContain('Save');
  const matched = await runtime.run(owner, { op: 'snapshot', taskId, waitForText: 'Ready' });
  expect(matched.matched).toBe(true);
  expect(matched.pageVersion).toBeGreaterThan(ready.pageVersion);
  const pausing = runtime.run(owner, { op: 'snapshot', taskId, waitForText: 'Absent' });
  await runtime.panel({
    type: 'control',
    action: 'take',
    controlEpoch: matched.controlEpoch,
    taskId,
  });
  const paused = await pausing;
  expect(paused.owner).toBe('user');
  expect(paused.snapshot).toBeUndefined();
  const timeout = await runtime.run(owner, { op: 'resume', taskId, waitMs: 10 });
  expect(timeout.owner).toBe('user');
  expect(timeout.snapshot).toBeUndefined();
  const cancel = runtime.run(owner, { op: 'resume', taskId, waitMs: 3000 });
  await runtime.panel({
    type: 'control',
    action: 'finish',
    taskId,
    controlEpoch: timeout.controlEpoch,
  });
  expect((await cancel).status).toBe('finished');
});
it('never exposes panel-only selection commands and bounds the wait budget', () => {
  const taskId = crypto.randomUUID();
  expect(
    BrowserCommandSchema.safeParse({ op: 'bind_sidebar', taskId, key: crypto.randomUUID() })
      .success,
  ).toBe(false);
  expect(BrowserCommandSchema.safeParse({ op: 'resume', taskId, waitMs: 8001 }).success).toBe(
    false,
  );
  expect(
    BrowserCommandSchema.safeParse({ op: 'snapshot', taskId, waitForText: '  ' }).success,
  ).toBe(false);
});
it('leaves connecting and wakes the original tool if an authorized page fails to open', async () => {
  const { runtime, href } = session({ work: true, failOpen: true });
  const owner = { runtimeId: 'primary', conversationId: 'room' };
  const task = await runtime.run(owner, {
    op: 'start',
    access: 'signed_in',
    intent: 'read',
    url: href,
  });
  const wait = runtime.run(owner, { op: 'resume', taskId: task.taskId, waitMs: 3000 });
  await runtime.panel({
    type: 'authorize',
    taskId: task.taskId,
    controlEpoch: task.controlEpoch,
    profileId: 'local',
    remember: false,
  });
  expect(await wait).toMatchObject({ status: 'failed', owner: 'user', busy: false });
  await runtime.reset();
});
