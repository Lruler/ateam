import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withBrowserLock } from './coordinator.js';
import { findEgoBrowserCli, readLocalBrowserPreference } from './ego-setup.js';
import { validateBrowserCall } from './tools.js';

const REF = /^(?:@|ref=)?([1-9]\d{0,8})$/;
const PAGE_LABEL = /^p[1-9]\d{0,8}$/;
const TASK_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_SCREENSHOT_BYTES = 6 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 512 * 1024;
const COMMAND_TIMEOUT_MS = 30_000;
const KEYS = [
  'Enter',
  'Tab',
  'Escape',
  'Space',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
];

function tool(
  name: string,
  description: string,
  properties: Record<string, object> = {},
  required: string[] = [],
): Tool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'The task ID returned when opening this task in Ego.',
        },
        ...properties,
      },
      required: name === 'ego_open' ? required : ['taskId', ...required],
      additionalProperties: false,
    },
  };
}

const ref = {
  type: 'string',
  description: 'Element reference from the current Ego snapshot, such as @3 or ref=3.',
};

export const EGO_BROWSER_TOOLS: Tool[] = [
  tool(
    'ego_open',
    'Start a new private Ego Lite task at an HTTP(S) URL and read the page. Keep the returned taskId for this task. Supply it only to navigate an existing task.',
    {
      url: { type: 'string', maxLength: 8_192 },
    },
    ['url'],
  ),
  tool(
    'ego_snapshot',
    'Read the Ego Lite task page. If only visibleText is returned, use it for read-only questions and get a new snapshot before acting on refs.',
  ),
  tool(
    'ego_click',
    'Click a current Ego element reference and read the resulting page. If you know the exact destination, supply expectedUrl to wait for navigation before reading.',
    {
      ref,
      expectedUrl: { type: 'string', maxLength: 8_192 },
    },
    ['ref'],
  ),
  tool(
    'ego_fill',
    'Fill a current Ego element reference and read the resulting page.',
    {
      ref,
      text: { type: 'string', maxLength: 16_384 },
    },
    ['ref', 'text'],
  ),
  tool(
    'ego_press',
    'Press a navigation or form key on a current Ego element reference and read the page.',
    {
      ref,
      key: { type: 'string', enum: KEYS },
    },
    ['ref', 'key'],
  ),
  tool('ego_screenshot', 'Capture a PNG screenshot of the current Ego task page.'),
  tool('ego_hand_off', 'Pause this task and give the user control of its Ego Lite space.'),
  tool(
    'ego_resume',
    'Resume this Ego Lite space only after the user explicitly confirms they are done.',
  ),
  tool('ego_finish', 'Finish this Ego task, keeping its result page open if needed.', {
    keep: { type: 'boolean' },
  }),
];

type EgoSession = {
  name: string;
  profileId: string;
  pageLabel: string;
  needsSnapshot: boolean;
  handedOff: boolean;
  pageUnavailable?: boolean;
  referencesUnavailable?: boolean;
};

type EgoResult = {
  pageLabel?: string;
  snapshot?: string;
  visibleText?: string;
  url?: string;
  finished?: boolean;
  handedOff?: boolean;
  screenshot?: boolean;
};

class EgoOperationError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const PAGE_ACTIONS = new Set(['ego_open', 'ego_click', 'ego_fill', 'ego_press']);

async function readSession(file: string): Promise<EgoSession | undefined> {
  try {
    const session = JSON.parse(await readFile(file, 'utf8')) as EgoSession;
    if (
      !session ||
      typeof session.name !== 'string' ||
      !/^Ateam [\da-f-]{36}$/.test(session.name) ||
      typeof session.profileId !== 'string' ||
      typeof session.pageLabel !== 'string' ||
      !PAGE_LABEL.test(session.pageLabel) ||
      typeof session.needsSnapshot !== 'boolean' ||
      typeof session.handedOff !== 'boolean' ||
      (session.pageUnavailable !== undefined && typeof session.pageUnavailable !== 'boolean') ||
      (session.referencesUnavailable !== undefined &&
        typeof session.referencesUnavailable !== 'boolean')
    ) {
      throw new Error('Invalid Ateam Ego Lite session state.');
    }
    return session;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function writeSession(file: string, state: EgoSession): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function urlForEgo(value: string): string {
  if (value.length > 8_192) throw new Error('Ego Lite URL is too long.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Ego Lite requires a complete HTTP(S) URL.');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('Ego Lite accepts HTTP(S) URLs without embedded credentials.');
  }
  return url.href;
}

// Keep all browser logic fixed. Values supplied by the caller are JSON data on
// stdin, including field contents, and never become shell arguments or code.
function egoScript(
  name: string,
  args: Record<string, unknown>,
  state: EgoSession,
  create: boolean,
  marker: string,
): string {
  return `
const input = ${JSON.stringify({ name, args, state, create, marker })};
const noActivePage = error => error?.code === 'EGO_WEB_CONTENTS_UNAVAILABLE'
  || /No active web contents/i.test(String(error?.message ?? ''));
async function visiblePage(page, nativeError) {
  // Ego can still read some pages when its native snapshots have no active WebContents.
  // This fallback only observes the task page and never returns actionable references.
  let visible;
  try {
    visible = await page.evaluate(() => ({
      url: location.href,
      visibleText: (document.body?.innerText ?? '').slice(0, 32_000),
    }));
  } catch {
    throw nativeError;
  }
  if (typeof visible?.url !== 'string' || typeof visible.visibleText !== 'string'
      || !visible.visibleText.trim() || (input.args.expectedUrl && visible.url !== input.args.expectedUrl)) {
    throw nativeError;
  }
  return { pageLabel: page.label, url: visible.url, visibleText: visible.visibleText };
}
try {
  let task;
  if (input.create) {
    task = await taskSpace(input.state.name, { profileId: input.state.profileId });
  } else {
    // Resolve the existing space by ID. Using a name with taskSpace could create a new space.
    const space = (await listTaskSpaces()).find(space =>
      space.name === input.state.name && space.profileId === input.state.profileId
    );
    if (!space) throw new Error('EGO_TASK_SPACE_NOT_FOUND');
    if (input.name === 'ego_resume') {
      task = await takeOverTaskSpace(space.id);
    } else {
      if (space.ownership === 'user' || space.ownership === 'agentDelegatedToUser') {
        throw new Error('EGO_TASK_SPACE_USER_IN_CONTROL');
      }
      task = await taskSpace(space.id);
    }
  }
  let page = input.name === 'ego_open' && input.state.pageUnavailable
    ? await task.newPage()
    : task.page(input.state.pageLabel);
  if (input.name === 'ego_resume') {
    const active = task.userPage();
    if (active && /^p[1-9]\\d{0,8}$/.test(active.label)) page = active;
  }
  const options = { timeout: 8_000 };
  let result;
  if (input.name === 'ego_finish') {
    await task.finish({ keep: input.args.keep ? [page.label] : [] });
    result = { finished: true };
  } else if (input.name === 'ego_hand_off') {
    await task.handOff();
    result = { handedOff: true };
  } else {
    if (input.name === 'ego_open') {
      await page.goto(input.args.url, { timeout: 18_000, waitUntil: 'domcontentloaded' });
    } else if (input.name === 'ego_click') {
      await page.click(input.args.ref, options);
      if (input.args.expectedUrl) {
        try {
          await page.waitForURL(input.args.expectedUrl, options);
        } catch (error) {
          if (!noActivePage(error)) throw error;
          result = await visiblePage(page, error);
        }
      }
    } else if (input.name === 'ego_fill') {
      await page.fill(input.args.ref, input.args.text, options);
    } else if (input.name === 'ego_press') {
      await page.press(input.args.ref, input.args.key, options);
    }
    if (input.name === 'ego_screenshot') {
      await page.screenshot({ path: input.args.path });
      result = { pageLabel: page.label, screenshot: true };
    } else if (!result) {
      try {
        const snapshot = await page.snapshot();
        result = { pageLabel: page.label, snapshot: snapshot.slice(0, 64_000) };
      } catch (error) {
        if (!noActivePage(error)) throw error;
        result = await visiblePage(page, error);
      }
    }
  }
  console.log(input.marker + JSON.stringify({ ok: true, result }));
} catch (error) {
  const code = noActivePage(error)
    ? 'EGO_PAGE_UNAVAILABLE'
    : String(error?.code ?? '').match(/^EGO_[A-Z0-9_]+$/)?.[0]
      ?? String(error?.message ?? '').match(/\\bEGO_[A-Z0-9_]+\\b/)?.[0];
  console.log(input.marker + JSON.stringify({ ok: false, code }));
}
`;
}

function runEgoCli(
  cli: string,
  script: string,
  marker: string,
  source: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<EgoResult> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(cli, ['nodejs'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: source.PATH || '/usr/bin:/bin' },
    });
    const output: Buffer[] = [];
    const diagnostics: Buffer[] = [];
    let bytes = 0;
    let failure: Error | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const stop = (error: Error) => {
      if (failure) return;
      failure = error;
      child.kill('SIGTERM');
      escalation = setTimeout(() => child.kill('SIGKILL'), 1_000);
    };
    const abort = () =>
      stop(new Error('Ego Lite operation canceled. Verify the page before continuing.'));
    const timer = setTimeout(
      () => stop(new Error('Ego Lite operation timed out. Verify the page before continuing.')),
      COMMAND_TIMEOUT_MS,
    );
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= MAX_OUTPUT_BYTES) chunks.push(chunk);
      else stop(new Error('Ego Lite returned too much data.'));
    };
    child.stdout.on('data', collect(output));
    child.stderr.on('data', collect(diagnostics));
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') stop(error);
    });
    child.once('error', (error) => {
      failure ??= error;
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      clearTimeout(escalation);
      signal?.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      try {
        // Several installed Ego versions emit the Node result on stderr.
        const lines = [output, diagnostics].flatMap((chunks) =>
          Buffer.concat(chunks).toString('utf8').split(/\r?\n/),
        );
        const replies = lines.filter((line) => line.startsWith(marker));
        if (code !== 0 || replies.length !== 1) {
          throw new EgoOperationError(
            'Ego Lite returned no browser result. Check that the app is running.',
          );
        }
        const payload = JSON.parse(replies[0]!.slice(marker.length));
        if (payload?.ok !== true || !payload.result || typeof payload.result !== 'object') {
          const errorCode =
            typeof payload?.code === 'string' && /^EGO_[A-Z0-9_]+$/.test(payload.code)
              ? payload.code
              : undefined;
          throw new EgoOperationError(
            `Ego Lite could not complete this operation${errorCode ? ` (${errorCode})` : ''}.`,
            errorCode,
          );
        }
        resolve(payload.result);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(script);
  });
}

function resultText(data: Record<string, unknown>, isError = false): CallToolResult {
  return {
    ...(isError && { isError: true }),
    content: [{ type: 'text', text: JSON.stringify(data) }],
  };
}

export class EgoBrowserBridge {
  constructor(
    private readonly dataRoot: string,
    private readonly source = process.env,
  ) {}

  async call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    const scope = this.source.SILVERHAND_BROWSER_SCOPE;
    let taskId: string | undefined;
    try {
      if (!scope) throw new Error('Missing Ateam browser session.');
      validateBrowserCall(name, args, EGO_BROWSER_TOOLS);
      if (typeof args.taskId === 'string' && !TASK_ID.test(args.taskId)) {
        throw new Error('Use the taskId returned by ego_open for this task.');
      }
      taskId = (args.taskId as string | undefined) ?? randomUUID();
      if (typeof args.text === 'string' && args.text.length > 16_384)
        throw new Error('Ego Lite field text is too long.');
      const input: Record<string, unknown> =
        name === 'ego_open' ? { url: urlForEgo(args.url as string) } : { ...args };
      if (typeof input.expectedUrl === 'string') input.expectedUrl = urlForEgo(input.expectedUrl);
      if (typeof input.ref === 'string') {
        const number = REF.exec(input.ref)?.[1];
        if (!number)
          throw new Error('Use an element reference from the Ego snapshot, such as ref=3.');
        input.ref = `@${number}`;
      }
      const dir = join(
        this.dataRoot,
        'browser-use',
        'ego-sessions',
        createHash('sha256').update(scope).digest('hex'),
      );
      const sessionFile = join(dir, `${taskId}.json`);
      return await withBrowserLock(
        dir,
        async () => {
          const existing = await readSession(sessionFile);
          if (!existing && name === 'ego_finish') return resultText({ taskId, finished: true });
          if (!existing && args.taskId !== undefined) {
            throw new Error('This Ego Lite task is unavailable. Start a new task with ego_open.');
          }
          const preference =
            name === 'ego_finish' ? null : await readLocalBrowserPreference(this.dataRoot);
          const selectedProfileId = preference?.browser === 'ego' ? preference.profileId : null;
          if (selectedProfileId === null && name !== 'ego_finish')
            throw new Error('Choose an Ego Lite profile in Ateam Browser Use settings first.');
          if (!existing && name !== 'ego_open') throw new Error('Open an Ego Lite page first.');
          if (existing && existing.profileId !== selectedProfileId && name !== 'ego_finish') {
            throw new Error(
              'The selected Ego Lite profile changed. Finish the current space before starting a new task.',
            );
          }
          if (existing?.handedOff && name === 'ego_finish') {
            await rm(sessionFile, { force: true });
            return resultText({ taskId, finished: true, space: existing.name, handedOff: true });
          }
          if (existing?.handedOff && name !== 'ego_resume') {
            throw new Error(
              'The user controls this Ego Lite space. Wait for their confirmation before resuming.',
            );
          }
          if (!existing?.handedOff && name === 'ego_resume')
            throw new Error('This Ego Lite task has not been handed off.');
          if (
            existing?.pageUnavailable &&
            name !== 'ego_open' &&
            name !== 'ego_snapshot' &&
            name !== 'ego_finish' &&
            name !== 'ego_resume'
          ) {
            throw new Error(
              'The page is unavailable. Use ego_open with this taskId and the intended URL.',
            );
          }
          if (
            existing?.needsSnapshot &&
            PAGE_ACTIONS.has(name) &&
            !(name === 'ego_open' && existing.pageUnavailable)
          ) {
            throw new Error(
              'Read the current Ego page with ego_snapshot before continuing the interrupted operation.',
            );
          }
          if (existing?.referencesUnavailable && typeof input.ref === 'string') {
            throw new Error('Get actionable references with ego_snapshot before interacting.');
          }
          const cli = await findEgoBrowserCli(this.dataRoot);
          if (!cli)
            throw new Error(
              'Ego Lite is unavailable. Prepare the browser in Ateam Browser Use settings.',
            );
          const profileId = existing?.profileId ?? selectedProfileId;
          if (!profileId)
            throw new Error('Choose an Ego Lite profile in Ateam Browser Use settings first.');
          const state = existing ?? {
            name: `Ateam ${randomUUID()}`,
            profileId,
            pageLabel: 'p1',
            needsSnapshot: false,
            handedOff: false,
          };
          signal?.throwIfAborted();
          // Persist uncertainty before an action. A canceled CLI call does not
          // establish that the browser stopped mutating the page.
          if (PAGE_ACTIONS.has(name) || name === 'ego_hand_off' || name === 'ego_finish') {
            await writeSession(sessionFile, {
              ...state,
              needsSnapshot: true,
              handedOff: name === 'ego_hand_off',
            });
          }
          const screenshotDir =
            name === 'ego_screenshot' ? await mkdtemp(join(dir, 'shot-')) : undefined;
          const screenshot = screenshotDir ? join(screenshotDir, 'page.png') : undefined;
          let retainScreenshot = false;
          try {
            const marker = `ATEAM_EGO_${randomUUID()} `;
            const result = await runEgoCli(
              cli,
              egoScript(name, screenshot ? { path: screenshot } : input, state, !existing, marker),
              marker,
              this.source,
              signal,
            );
            if (result.finished === true && name === 'ego_finish') {
              await rm(sessionFile, { force: true });
              return resultText({
                taskId,
                finished: true,
                space: state.name,
                keptPage: args.keep === true,
              });
            }
            if (result.handedOff === true && name === 'ego_hand_off') {
              return resultText({ taskId, handedOff: true, space: state.name });
            }
            if (result.screenshot === true && screenshot) {
              const info = await stat(screenshot);
              if (!info.isFile() || info.size > MAX_SCREENSHOT_BYTES)
                throw new Error('Ego Lite screenshot exceeds the size limit.');
              const bytes = await readFile(screenshot);
              if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
                throw new Error('Ego Lite returned an invalid PNG screenshot.');
              }
              retainScreenshot = true;
              return {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({ taskId, path: screenshot, space: state.name }),
                  },
                  { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') },
                ],
              };
            }
            const snapshotAvailable = typeof result.snapshot === 'string';
            if (
              (!snapshotAvailable && typeof result.visibleText !== 'string') ||
              typeof result.pageLabel !== 'string' ||
              !PAGE_LABEL.test(result.pageLabel)
            ) {
              throw new Error('Ego Lite returned no readable page snapshot.');
            }
            await writeSession(sessionFile, {
              ...state,
              pageLabel: result.pageLabel,
              needsSnapshot: false,
              handedOff: false,
              pageUnavailable: false,
              referencesUnavailable: !snapshotAvailable,
            });
            return resultText({
              taskId,
              space: state.name,
              ...(snapshotAvailable
                ? { snapshot: result.snapshot }
                : { url: result.url, visibleText: result.visibleText }),
            });
          } catch (error) {
            if (
              error instanceof EgoOperationError &&
              error.code === 'EGO_TASK_SPACE_NOT_FOUND' &&
              existing
            ) {
              await rm(sessionFile, { force: true });
              return resultText(
                { error: 'The Ego Lite space is closed. Open a page to start a new task.' },
                true,
              );
            }
            if (
              error instanceof EgoOperationError &&
              error.code === 'EGO_TASK_SPACE_USER_IN_CONTROL'
            ) {
              await writeSession(sessionFile, { ...state, needsSnapshot: true, handedOff: true });
              return resultText(
                {
                  taskId,
                  error:
                    'The user controls this Ego Lite space. Wait for their confirmation before resuming.',
                },
                true,
              );
            }
            if (error instanceof EgoOperationError && error.code === 'EGO_PAGE_UNAVAILABLE') {
              await writeSession(sessionFile, {
                ...state,
                pageUnavailable: true,
                needsSnapshot: true,
              });
              return resultText(
                {
                  taskId,
                  error:
                    'Ego Lite lost its active page. Verify any prior action before repeating it. Use ego_open with this taskId and the intended URL to continue.',
                },
                true,
              );
            }
            throw error;
          } finally {
            if (screenshotDir && !retainScreenshot)
              await rm(screenshotDir, { recursive: true, force: true });
          }
        },
        signal,
      );
    } catch (error) {
      return resultText(
        {
          ...(taskId ? { taskId } : {}),
          error: error instanceof Error ? error.message : String(error),
        },
        true,
      );
    }
  }
}
