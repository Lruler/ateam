import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDaemonLogger } from '../src/daemon/logger.js';
import { Supervisor } from '../src/daemon/supervisor/index.js';
import { CodexDriver } from '../src/drivers/codex.js';
import type { Driver, DriverSpawnContext } from '../src/drivers/index.js';
import {
  projectInstructions,
  ProjectWorkspaceStore,
  ProjectWriters,
} from '../src/project-workspace.js';
import { RuntimeDeliverParamsSchema, type EventFrame } from '../src/protocol.js';
import { testRuntimeStartResolveDeps, testStartOptions } from './_helpers/runtime-start-options.js';

const scope = JSON.stringify(['embedded', 'me']);
const url = 'http://127.0.0.1:9876';
const assignment = {
  workspace_id: 'ws1',
  user_id: 'me',
  repository_ids: ['repo-1', 'a', 'b'],
  task_id: 'abcde-fg_1234567',
  run_id: 'run1',
  stage: 'work' as const,
};
let root: string;
let app: string;
let folder: string;
let store: ProjectWorkspaceStore;
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { encoding: 'utf8', input: '' },
  ).trim();
const grant = (repo = false) =>
  store.bind('ws1', {
    root: folder,
    repositories: repo ? [{ root: folder, id: 'repo-1' }] : [],
    activeRepositoryId: repo ? 'repo-1' : null,
    agentAccess: true,
  });
function seed() {
  git(folder, 'init', '--quiet');
  const tree = git(folder, 'mktree');
  const head = git(folder, 'commit-tree', tree, '-m', 'baseline');
  git(folder, 'update-ref', 'HEAD', head);
  return head;
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ateam-project-')));
  app = join(root, 'app');
  folder = join(root, 'folder with spaces');
  await mkdir(folder);
  ProjectWorkspaceStore.activate(app, scope, 'computer', url);
  store = new ProjectWorkspaceStore(app, scope, 'computer');
});
afterEach(async () => rm(root, { recursive: true, force: true }));

describe('project workspace authorization', () => {
  it('checks service, user, computer, grant, directory identity and revocation independently', async () => {
    const resolve = (host = 'computer', server = url, user = 'me') =>
      ProjectWorkspaceStore.resolve(app, host, server, { ...assignment, user_id: user });
    const { id } = await grant();
    expect((await new ProjectWorkspaceStore(app, scope, 'computer').read('ws1'))?.id).toBe(id);
    expect(await new ProjectWorkspaceStore(app, scope, 'other').read('ws1')).toBeNull();
    expect(await new ProjectWorkspaceStore(app, 'foreign', 'computer').read('ws1')).toBeNull();
    expect(await resolve('other')).toBeNull();
    expect(await resolve('computer', url, 'another')).toBeNull();
    expect(await resolve('computer', 'https://other.test')).toBeNull();
    const plan = await resolve();
    expect(await plan?.authorized()).toBe(true);
    await store.setAgentAccess('ws1', false);
    expect(await plan?.authorized()).toBe(false);
    expect(await resolve()).toBeNull();
    await store.setAgentAccess('ws1', true);
    expect(await plan?.authorized()).toBe(false);
    await rename(folder, folder + '-previous');
    await mkdir(folder);
    expect(await store.read('ws1')).toBeNull();
    await grant();
    const current = await resolve();
    ProjectWorkspaceStore.deactivate(app);
    expect(await current?.authorized()).toBe(false);
    expect(await resolve()).toBeNull();
  });

  it('pins a choice made before registration to the first local computer', async () => {
    store = new ProjectWorkspaceStore(app, scope, null);
    const pending = await grant();
    expect(pending.hostId).toBeNull();
    const claimed = new ProjectWorkspaceStore(app, scope, 'computer');
    expect((await claimed.read('ws1'))?.hostId).toBe('computer');
    expect((await claimed.read('ws1'))?.id).toBe(pending.id);
    expect(await new ProjectWorkspaceStore(app, scope, 'another').read('ws1')).toBeNull();
  });

  it('denies removed and unverified checkouts for new or pinned deliveries but keeps plain directories available', async () => {
    const removed = { ...assignment, repository_ids: [] };
    const resolve = (
      request: NonNullable<import('../src/protocol.js').RuntimeDelivery['project_execution']>,
    ) => ProjectWorkspaceStore.resolve(app, 'computer', url, request);
    await grant();
    expect(await resolve(removed)).not.toBeNull();
    seed();
    await grant(true);
    expect(await resolve(removed)).toBeNull();
    expect(await resolve({ ...assignment, repository_ids: undefined })).toBeNull();
    const granted = await resolve(assignment);
    await granted!.prepare();
    expect(await resolve({ ...removed, stage: 'verify', task_id: 'verify_task' })).toBeNull();
    expect(await resolve({ ...removed, stage: null, run_id: null, task_id: null })).toBeNull();
  });

  it('uses a distinct Git checkout per task and reopens the worker checkout for verification', async () => {
    const base = seed();
    await writeFile(join(folder, 'user-draft'), 'keep');
    await grant(true);
    const writers = new ProjectWriters();
    const worker = await ProjectWorkspaceStore.resolve(app, 'computer', url, assignment);
    const other = await ProjectWorkspaceStore.resolve(app, 'computer', url, {
      ...assignment,
      run_id: 'other',
      task_id: 'other_task',
    });
    const [one, two] = await Promise.all([writers.reserve(worker!), writers.reserve(other!)]);
    expect(one!.location.base).toBe(base);
    expect(projectInstructions(one!)).toContain('\nAteam-Task: ' + assignment.task_id + '\n');
    expect(projectInstructions(one!)).toContain('full commit SHA');
    expect(await worker!.authorized(one!.location)).toBe(true);
    expect(one!.location.root).not.toBe(folder);
    expect(one!.location.root).not.toBe(two!.location.root);
    expect(await readdir(one!.location.root)).toEqual(['.git']);
    await writeFile(join(one!.location.root, 'report.md'), 'worker');
    const verify = await ProjectWorkspaceStore.resolve(app, 'computer', url, {
      ...assignment,
      stage: 'verify',
      task_id: 'verify_task',
    });
    expect(await writers.reserve(verify!)).toBeNull();
    await worker!.record(one!.location, 'worker', Date.now());
    one!.release();
    const review = await writers.reserve(verify!);
    expect(review!.location.root).toBe(one!.location.root);
    expect(projectInstructions(review!)).not.toContain('Ateam-Task:');
    expect(projectInstructions(review!)).toContain('without editing or committing');
    expect(await readFile(join(review!.location.root, 'report.md'), 'utf8')).toBe('worker');
    expect(git(folder, 'status', '--short')).toBe('?? user-draft');
    const [record] = await store.executions('ws1', assignment.task_id);
    expect(record?.root).toBe(one!.location.root);
    expect(await store.execution('ws1', record!.id)).toEqual(record);
    await store.forget('ws1');
    expect(await store.execution('ws1', record!.id)).toBeNull();
    expect(await readFile(join(review!.location.root, 'report.md'), 'utf8')).toBe('worker');
  });

  it('pins a run to its original checkout while new requests follow the selected repository', async () => {
    const parent = folder;
    folder = join(parent, 'repo-a');
    await mkdir(folder);
    seed();
    const first = folder;
    folder = join(parent, 'repo-b');
    await mkdir(folder);
    seed();
    await store.bind('ws1', {
      root: parent,
      agentAccess: true,
      activeRepositoryId: 'a',
      repositories: [
        { id: 'a', root: first },
        { id: 'b', root: folder },
      ],
    });
    const writer = new ProjectWriters();
    const work = await ProjectWorkspaceStore.resolve(app, 'computer', url, assignment);
    const one = await writer.reserve(work!);
    expect(one!.location.repositoryId).toBe('a');
    one!.release();
    await store.select('ws1', 'b');
    const review = await ProjectWorkspaceStore.resolve(app, 'computer', url, {
      ...assignment,
      stage: 'verify',
      task_id: 'verify-task',
    });
    const other = await ProjectWorkspaceStore.resolve(app, 'computer', url, {
      ...assignment,
      run_id: 'next-run',
      task_id: 'another-task',
    });
    const [verify, next] = await Promise.all([writer.reserve(review!), writer.reserve(other!)]);
    expect(verify!.location.root).toBe(one!.location.root);
    expect(next!.location.repositoryId).toBe('b');
    await rename(join(first, '.git'), join(first, 'replaced'));
    git(first, 'init', '--quiet');
    expect(await work!.authorized(one!.location)).toBe(false);
    expect(await store.read('ws1')).toBeNull();
  });

  it('never initializes Git in a user directory when Codex binds IO', async () => {
    const prompt = join(app, 'prompt');
    await writeFile(prompt, 'instructions');
    const driver = new CodexDriver();
    driver.bindIO({
      writeLine: async () => {},
      spawnCtx: {
        agentId: 'a1',
        agentName: 'worker',
        externalWorkspace: true,
        workspacePath: folder,
        cliSessionId: null,
        model: null,
        reasoningEffort: null,
        fastMode: null,
        systemPromptPath: prompt,
        initialPrompt: '',
      },
    });
    expect(await readdir(folder)).toEqual([]);
  });
});

describe('Supervisor project delivery', () => {
  it('spawns in the authorized cwd, serializes writers and retires a mismatched process without leaking memory or session', async () => {
    await grant();
    const memory = join(app, 'agents', 'a1', 'workspaces', 'ws1');
    await mkdir(memory, { recursive: true });
    await writeFile(join(memory, 'MEMORY.md'), 'PRIVATE AGENT MEMORY');
    await writeFile(join(folder, 'MEMORY.md'), 'USER PROJECT FILE');
    const events: EventFrame[] = [];
    const childOutput: string[] = [];
    const captures: { ctx: DriverSpawnContext; prompt: string }[] = [];
    const logger = createDaemonLogger({ dir: join(app, 'logs') });
    const driver = (): Driver => ({
      kind: 'claude',
      binary: process.execPath,
      kickoffMode: 'self_inits',
      releaseProfile: 'native-steer',
      admissionPolicy: 'write-success',
      oneShot: false,
      hasActiveTurn: () =>
        !events.some((e) => e.event === 'runtime_parsed_event' && e.parsed.kind === 'turn_end'),
      supportsNativeStandingPrompt: true,
      initLivenessSilenceMs: 30_000,
      initPreProtocolCapMs: 30_000,
      initPostProtocolMs: 30_000,
      applyEnv: (env) => ({ ...env }),
      encodeStdinMessage: (text) => text,
      encodeInterruptControl: () => null,
      buildArgs: (ctx) => {
        captures.push({ ctx, prompt: readFileSync(ctx.systemPromptPath, 'utf8') });
        return [
          '-e',
          'console.log(process.cwd());process.stdin.on("data",()=>setTimeout(()=>console.log("finished"),180))',
          '--',
        ];
      },
      parseLine: (line) => {
        childOutput.push(line);
        return line === 'finished'
          ? [{ kind: 'turn_end' }]
          : [{ kind: 'session_init', sessionId: 'session' }];
      },
      classifyInitProgress: () => null,
    });
    const supervisor = new Supervisor({
      appDataRoot: app,
      logger,
      emit: (event) => events.push(event),
      driverFor: driver,
      resolveRuntime: async () => ({ binary: process.execPath, version: null }),
      emitRawRuntimeOutput: true,
      runtimeStartResolveDeps: testRuntimeStartResolveDeps({
        computerId: 'computer',
        agentHomeRootDir: join(app, 'agents'),
      }),
      controlPlaneServerUrl: () => url,
    });
    const deliver = (agentId: string, number: number, taskId: string | null, automated = false) => {
      const options = testStartOptions({ agentId, cliSessionId: 'old-session' });
      return supervisor.deliver(
        RuntimeDeliverParamsSchema.parse({
          conversation_id: 'c1',
          agent_id: agentId,
          runtime_generation: 1,
          kind: 'message',
          target: { workspace: options.workspace, conversation_id: 'c1' },
          text: 'work',
          delivery_ids: [number],
          deliveries: [
            {
              delivery_id: number,
              seq: number,
              ...(automated
                ? { isolated_automation: true }
                : {
                    project_execution: {
                      ...assignment,
                      task_id: taskId,
                      run_id: null,
                      stage: null,
                    },
                  }),
              presentation: { body: 'work', instruction: 'system' },
            },
          ],
          spawn_options: options,
        }),
        { owner: 'test' },
      );
    };
    const turns = () =>
      events.filter((e) => e.event === 'runtime_parsed_event' && e.parsed.kind === 'turn_end')
        .length;
    try {
      const one = await deliver('a1', 1, 'task1');
      expect(one.disposition).toBe('spawning');
      expect(await deliver('a2', 2, 'task2')).toEqual({
        disposition: 'refused',
        reason: 'project_busy',
      });
      await vi.waitFor(() =>
        expect(events.some((e) => e.event === 'runtime_delivery_consumed')).toBe(true),
      );
      // A new ordinary message must reach stale-receive while the task is active.
      expect((await deliver('a1', 4, null)).disposition).not.toBe('refused');
      await vi.waitFor(() => expect(turns()).toBeGreaterThanOrEqual(1), { timeout: 3000 });
      expect(childOutput).toContain(folder);
      expect(events.some((e) => e.event === 'runtime_output')).toBe(false);
      expect(captures[0]!.prompt).toContain('PRIVATE AGENT MEMORY');
      expect(captures[0]!.prompt).not.toContain('USER PROJECT FILE');
      expect(captures[0]!.ctx.cliSessionId).toBeNull();
      expect((await deliver('a2', 2, 'task2')).disposition).toBe('spawning');
      await vi.waitFor(
        () =>
          expect(
            events.some(
              (e) =>
                e.event === 'runtime_parsed_event' &&
                e.agent_id === 'a2' &&
                e.parsed.kind === 'turn_end',
            ),
          ).toBe(true),
        { timeout: 3000 },
      );
      await store.setAgentAccess('ws1', false);
      expect((await deliver('a1', 3, null)).disposition).toBe('spawning');
      expect(captures.at(-1)!.ctx.workspacePath).toBe(memory);
      expect(captures.at(-1)!.ctx.cliSessionId).toBe('old-session');
      const afterChat = turns();
      await vi.waitFor(() => expect(turns()).toBeGreaterThan(afterChat), { timeout: 3000 });
      const beforeWake = turns();
      expect((await deliver('a1', 5, null, true)).disposition).toBe('spawning');
      expect(captures.at(-1)!.ctx.cliSessionId).toBeNull();
      await vi.waitFor(() => expect(turns()).toBeGreaterThan(beforeWake), { timeout: 3000 });
      expect((await deliver('a1', 6, null)).disposition).toBe('spawning');
      expect(captures.at(-1)!.ctx.cliSessionId).toBe('old-session');
      expect(await readdir(folder)).toEqual(['MEMORY.md']);
      expect((await store.executions('ws1')).map((e) => e.taskId)).toEqual(['task2', 'task1']);
    } finally {
      await supervisor.stopAll({});
      await logger.close();
    }
  });
});

it('rechecks isolated checkouts when the application data root uses a directory alias', async () => {
  seed();
  await grant(true);
  const { symlink } = await import('node:fs/promises');
  const alias = join(root, 'profile-link');
  await symlink(app, alias, 'dir');
  const plan = await ProjectWorkspaceStore.resolve(alias, 'computer', url, assignment);
  const location = await plan!.prepare();
  expect(await plan!.authorized(location)).toBe(true);
  await plan!.record(location, 'worker', Date.now());
  expect((await store.executions('ws1'))[0]?.root).toBe(location.root);
}, 30000);
