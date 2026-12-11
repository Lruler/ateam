import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EgoBrowserBridge } from '../src/browser-use/ego-bridge.js';
import { findEgoBrowserCli, readLocalBrowserPreference } from '../src/browser-use/ego-setup.js';

vi.mock('../src/browser-use/ego-setup.js', () => ({
  findEgoBrowserCli: vi.fn(),
  readLocalBrowserPreference: vi.fn(),
}));

function message(result: CallToolResult): Record<string, unknown> {
  const item = result.content[0];
  if (item?.type !== 'text') throw new Error('No text result');
  return JSON.parse(item.text);
}

type RecordedCall = {
  name: string;
  args: Record<string, unknown>;
  create: boolean;
  state: { name: string; profileId: string; pageLabel: string };
  argv: string[];
};

describe('Ego Browser Use', () => {
  let dir: string;
  let trace: string;

  function browser(scope = 'agent:conversation') {
    return new EgoBrowserBridge(dir, { ...process.env, SILVERHAND_BROWSER_SCOPE: scope });
  }

  async function openTask() {
    const result = await browser().call('ego_open', { url: 'https://example.com/' });
    expect(result.isError).toBeUndefined();
    return message(result).taskId as string;
  }

  async function calls(): Promise<RecordedCall[]> {
    const log = await readFile(trace, 'utf8');
    return log
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ateam-ego-test-'));
    trace = join(dir, 'capture.jsonl');
    const fakeCli = join(dir, 'ego-browser');
    await writeFile(
      fakeCli,
      String.raw`#!${process.execPath}
const fs = require('node:fs');
const script = fs.readFileSync(0, 'utf8');
const input = JSON.parse(script.split('\n').find(line => line.startsWith('const input = ')).slice(14, -1));
fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify({...input, argv: process.argv.slice(2)}) + '\n');
let reached;
const makePage = label => ({
  label,
  goto: async () => {},
  click: ref => ref === '@99' ? new Promise(resolve => setTimeout(resolve, 60_000)) : undefined,
  waitForURL: async url => {
    reached = url;
    if (input.args.ref === '@4') throw new Error('waitForURL: No active web contents');
  },
  fill: async () => {},
  press: async () => {},
  snapshot: async () => {
    if (input.args.url === 'https://example.com/lost') throw new Error('snapshot: No active web contents');
    if (reached === 'https://example.com/issues') {
      throw Object.assign(new Error('Native snapshot unavailable'), { code: 'EGO_WEB_CONTENTS_UNAVAILABLE' });
    }
    return '@3 Button';
  },
  evaluate: async () => {
    if (reached !== 'https://example.com/issues') throw new Error('Page unavailable');
    return { url: reached, visibleText: 'Issues\nOpen\nClosed' };
  },
  screenshot: async ({path}) => fs.writeFileSync(path, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
});
const task = { page: makePage, userPage: () => makePage('p2'), newPage: async () => makePage('p3'), handOff: async () => {}, finish: async () => {} };
const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
new AsyncFunction('taskSpace', 'listTaskSpaces', 'takeOverTaskSpace', 'console', script)(
  async () => task,
  async () => [{id: 42, name: input.state.name, profileId: input.state.profileId, ownership: 'agent'}],
  async () => task,
  { log: console.error },
).catch(() => { process.exitCode = 1; });`,
      { mode: 0o700 },
    );
    vi.mocked(findEgoBrowserCli).mockResolvedValue(fakeCli);
    vi.mocked(readLocalBrowserPreference).mockResolvedValue({ browser: 'ego', profileId: 'Work' });
  });

  afterEach(async () => {
    vi.resetAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('resumes explicit tasks across CLI processes without sharing their spaces', async () => {
    const first = await browser().call('ego_open', { url: 'https://example.com/' });
    expect(message(first).snapshot).toBe('@3 Button');
    const taskId = message(first).taskId;
    const typed = 'a\nuser value with spaces';
    expect(
      (await browser().call('ego_fill', { taskId, ref: 'ref=3', text: typed })).isError,
    ).toBeUndefined();
    const otherTaskId = await openTask();
    expect(otherTaskId).not.toBe(taskId);
    expect((await browser().call('ego_snapshot', { taskId })).isError).toBeUndefined();
    expect((await browser('agent:another').call('ego_snapshot', { taskId })).isError).toBe(true);
    const [open, fill, other, read] = await calls();
    expect(open).toMatchObject({ create: true, state: { profileId: 'Work' } });
    expect(fill).toMatchObject({
      create: false,
      args: { ref: '@3', text: typed },
      argv: ['nodejs'],
    });
    expect(fill!.state.name).toBe(open!.state.name);
    expect(other!.state.name).not.toBe(open!.state.name);
    expect(read!.state.name).toBe(open!.state.name);
  });

  it('rejects alternate URL protocols and raw CSS targets before launching the browser', async () => {
    expect((await browser().call('ego_open', { url: 'file:///tmp/page.html' })).isError).toBe(true);
    const invalid = await browser().call('ego_click', {
      taskId: 'bba2253d-08a0-44cb-9c8b-e9a308f88bcd',
      ref: 'body',
    });
    expect(invalid.isError).toBe(true);
    expect(message(invalid).error).toContain('element reference');
    await expect(access(trace)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('waits for resume after handoff and continues in the page the user controlled', async () => {
    const taskId = await openTask();
    expect(message(await browser().call('ego_hand_off', { taskId })).handedOff).toBe(true);
    expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBe(true);
    expect((await browser().call('ego_resume', { taskId })).isError).toBeUndefined();
    await browser().call('ego_finish', { taskId, keep: true });
    const log = await calls();
    expect(log.map((call) => call.name)).toEqual([
      'ego_open',
      'ego_hand_off',
      'ego_resume',
      'ego_finish',
    ]);
    expect(log[3]).toMatchObject({ state: { pageLabel: 'p2' }, args: { keep: true } });
  });

  it('requires a fresh snapshot before another input after an interrupted operation', async () => {
    const taskId = await openTask();
    const cancel = new AbortController();
    const action = browser().call('ego_click', { taskId, ref: '@99' }, cancel.signal);
    await vi.waitFor(async () => expect(await calls()).toHaveLength(2));
    cancel.abort();
    expect((await action).isError).toBe(true);
    expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBe(true);
    await browser().call('ego_snapshot', { taskId });
    expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBeUndefined();
    expect((await calls()).map((call) => call.name)).toEqual([
      'ego_open',
      'ego_click',
      'ego_snapshot',
      'ego_click',
    ]);
  });

  it('reopens a vanished page in the same task only when explicitly asked', async () => {
    const missing = await browser().call('ego_open', { url: 'https://example.com/lost' });
    expect(missing.isError).toBe(true);
    const { taskId } = message(missing);
    expect(message(missing).error).toContain('lost its active page');
    expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBe(true);
    const recovered = await browser().call('ego_open', { taskId, url: 'https://example.com/' });
    expect(message(recovered)).toMatchObject({ taskId, snapshot: '@3 Button' });
    await browser().call('ego_finish', { taskId });
    const [first, reopen, finish] = await calls();
    expect(reopen!.state.name).toBe(first!.state.name);
    expect(finish!.state.pageLabel).toBe('p3');
  });

  it.each(['@3', '@4'])(
    'reads visible text when the native snapshot or navigation wait fails (%s)',
    async (ref) => {
      const taskId = await openTask();
      const result = await browser().call('ego_click', {
        taskId,
        ref,
        expectedUrl: 'https://example.com/issues',
      });
      expect(result.isError).toBeUndefined();
      expect(message(result)).toMatchObject({
        taskId,
        url: 'https://example.com/issues',
        visibleText: 'Issues\nOpen\nClosed',
      });
      expect(message(result)).not.toHaveProperty('snapshot');
      expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBe(true);
      expect(
        (await browser().call('ego_open', { taskId, url: 'https://example.com/' })).isError,
      ).toBeUndefined();
      expect((await browser().call('ego_snapshot', { taskId })).isError).toBeUndefined();
      expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBeUndefined();
    },
  );

  it('pins the active task to its chosen browser profile and retains a readable screenshot', async () => {
    const taskId = await openTask();
    const screenshot = await browser().call('ego_screenshot', { taskId });
    const screenshotPath = message(screenshot).path;
    expect(typeof screenshotPath).toBe('string');
    expect(screenshot.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect((await browser().call('ego_click', { taskId, ref: '@3' })).isError).toBeUndefined();
    vi.mocked(readLocalBrowserPreference).mockResolvedValue({
      browser: 'ego',
      profileId: 'Personal',
    });
    expect(
      (await browser().call('ego_open', { taskId, url: 'https://example.com/' })).isError,
    ).toBe(true);
    vi.mocked(readLocalBrowserPreference).mockResolvedValue({ browser: 'chrome' });
    expect(message(await browser().call('ego_finish', { taskId })).finished).toBe(true);
    vi.mocked(readLocalBrowserPreference).mockResolvedValue({
      browser: 'ego',
      profileId: 'Personal',
    });
    await browser().call('ego_open', { url: 'https://example.com/' });
    expect((await calls()).at(-1)).toMatchObject({
      create: true,
      state: { profileId: 'Personal' },
    });
  });
});
