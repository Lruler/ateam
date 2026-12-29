import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { resolveDesktopAppPaths } from '@ateam/shared/app-data-layout';
import { z } from 'zod';
import type { RuntimeDelivery } from './protocol.js';
import type { ParsedEvent } from '@ateam/shared';

const run = promisify(execFile);
const id = z.string().min(1).max(256);
const folder = z.object({ root: z.string().min(1), identity: id });
const grantSchema = folder.extend({
  id: z.string().uuid(),
  hostId: id.nullable(),
  repositories: z.array(folder.extend({ id })).max(16),
  activeRepositoryId: id.nullable(),
  agentAccess: z.boolean(),
  permissionId: z.string().uuid(),
});
export type ProjectWorkspaceGrant = z.infer<typeof grantSchema>;
const locationSchema = folder.extend({
  repositoryId: id.nullable(),
  branch: z.string().nullable(),
  base: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .nullable(),
});
type Location = z.infer<typeof locationSchema>;
const executionSchema = locationSchema.extend({
  id: z.string().uuid(),
  taskId: id.nullable(),
  agentId: id,
  startedAt: z.string().datetime(),
  runId: id.nullable(),
  stage: z.enum(['work', 'verify']).nullable(),
});
export type ProjectWorkspaceExecution = z.infer<typeof executionSchema>;
type Assignment = NonNullable<RuntimeDelivery['project_execution']>;
const sessionSchema = z.object({
  scope: z.string(),
  hostId: id,
  origin: z.string(),
  pid: z.number().int().positive(),
  epoch: id,
});
const hash = (...keys: unknown[]) =>
  createHash('sha256').update(JSON.stringify(keys)).digest('hex');
const sessionFile = (appRoot: string) =>
  join(resolveDesktopAppPaths(appRoot).run.root, 'project-workspace-session.json');

async function load(file: string) {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function save(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  await rename(temp, file);
}

function inside(root: string, path: string) {
  const sub = relative(root, path);
  return !isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep);
}

export function clearGitSelectors(env: NodeJS.ProcessEnv) {
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[key];
}

async function git(root: string, ...args: string[]) {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
  };
  clearGitSelectors(env);
  // Never execute a repository post-checkout hook on an automatic checkout.
  const { stdout } = await run(
    'git',
    [
      '--no-pager',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-C',
      root,
      ...args,
    ],
    {
      env,
      maxBuffer: 1024 * 1024,
      ...(args[0] === 'worktree' ? {} : { timeout: 10_000 }),
    },
  );
  return stdout.replace(/\r?\n$/, '');
}

async function fingerprint(root: string) {
  const [actual, info] = await Promise.all([realpath(root), stat(root, { bigint: true })]);
  if (!isAbsolute(root) || actual !== root || !info.isDirectory())
    throw new Error('workbench_folder_changed');
  return [info.dev, info.ino, info.birthtimeNs].join('-');
}

async function inspect(root: string, repository: boolean, verifyGit = true) {
  const identity = await fingerprint(root);
  if (!repository) return { root, identity };
  // Bind with Git's authority. Later file/terminal checks compare filesystem
  // identities directly, including linked-worktree gitdir/commondir pointers.
  const marker = join(root, '.git');
  const info = await lstat(marker);
  let dir = marker;
  if (info.isFile()) {
    const pointer = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(marker, 'utf8'));
    if (!pointer) throw new Error('git_wrong_repo');
    dir = resolve(root, pointer[1]!);
  } else if (!info.isDirectory()) throw new Error('git_wrong_repo');
  const commonPointer = await readFile(join(dir, 'commondir'), 'utf8').catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return '.';
      throw err;
    },
  );
  const common = resolve(dir, commonPointer.replace(/\r?\n$/, ''));
  if (verifyGit) {
    const [base, actualDir, actualCommon] = await Promise.all([
      git(root, 'rev-parse', '--show-toplevel'),
      git(root, 'rev-parse', '--absolute-git-dir'),
      git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    ]);
    if (base !== root || dir !== actualDir || common !== actualCommon)
      throw new Error('git_wrong_repo');
  }
  const gitIds = await Promise.all([dir, common].map(fingerprint));
  return { root, identity: [identity, ...gitIds].join('/') };
}

function currentSession(appRoot: string) {
  try {
    const record = sessionSchema.parse(JSON.parse(readFileSync(sessionFile(appRoot), 'utf8')));
    process.kill(record.pid, 0);
    return record;
  } catch {
    return null;
  }
}

/** Desktop owns grants and the short-lived, authenticated session. A daemon
 * may resolve an assignment from them, but no local path crosses the wire. */
export class ProjectWorkspaceStore {
  private readonly directory: string;
  constructor(
    appRoot: string,
    scope: string,
    private readonly hostId: string | null,
  ) {
    this.directory = join(
      resolveDesktopAppPaths(appRoot).desktop.root,
      'project-workspaces',
      hash(scope),
    );
  }

  static activate(appRoot: string, scope: string, hostId: string, serverUrl: string) {
    const [server] = JSON.parse(scope) as [string, string];
    const origin = new URL(serverUrl).origin;
    if (!hostId || (server !== 'embedded' && new URL(server).origin !== origin))
      throw new Error('git_access_changed');
    const previous = currentSession(appRoot);
    if (
      previous?.pid === process.pid &&
      previous.scope === scope &&
      previous.hostId === hostId &&
      previous.origin === origin
    )
      return;
    const file = sessionFile(appRoot);
    const temp = file + '.' + randomUUID();
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(
      temp,
      JSON.stringify({ scope, hostId, origin, pid: process.pid, epoch: randomUUID() }),
      { flag: 'wx', mode: 0o600 },
    );
    renameSync(temp, file);
  }

  static deactivate(appRoot: string) {
    rmSync(sessionFile(appRoot), { force: true });
  }

  private file(project: string) {
    return join(this.directory, hash(id.parse(project)), 'grant.json');
  }

  async bind(
    project: string,
    input: {
      root: string;
      repositories: { id: string; root: string }[];
      activeRepositoryId: string | null;
      agentAccess: boolean;
    },
  ): Promise<ProjectWorkspaceGrant> {
    const [selected, repositories] = await Promise.all([
      inspect(input.root, false),
      Promise.all(
        input.repositories.map(async (repo) => {
          if (!inside(input.root, repo.root)) throw new Error('git_wrong_repo');
          return { id: repo.id, ...(await inspect(repo.root, true)) };
        }),
      ),
    ]);
    if (
      new Set(repositories.map((repo) => repo.id)).size !== repositories.length ||
      (input.activeRepositoryId !== null &&
        !repositories.some((repo) => repo.id === input.activeRepositoryId))
    )
      throw new Error('git_wrong_repo');
    const grant = grantSchema.parse({
      ...input,
      ...selected,
      id: randomUUID(),
      permissionId: randomUUID(),
      hostId: this.hostId,
      repositories,
    });
    await save(this.file(project), grant);
    return grant;
  }

  async read(project: string): Promise<ProjectWorkspaceGrant | null> {
    const file = this.file(project);
    const stored = await load(file);
    if (!stored) return null;
    const grant = grantSchema.parse(stored);
    if (grant.hostId && grant.hostId !== this.hostId) return null;
    try {
      const [root, ...repos] = await Promise.all([
        inspect(grant.root, false),
        ...grant.repositories.map((repo) => inspect(repo.root, true, false)),
      ]);
      if (
        root.identity !== grant.identity ||
        grant.repositories.some(
          (repo, i) => !inside(grant.root, repo.root) || repos[i]?.identity !== repo.identity,
        )
      )
        return null;
    } catch {
      return null;
    }
    if (!grant.hostId) {
      // A choice can precede host registration. Pin it once without
      // rewriting the grant: an asynchronous read must never resurrect a
      // grant concurrently removed by the desktop.
      const pin = join(dirname(file), grant.id + '.host');
      if (this.hostId) {
        await writeFile(pin, this.hostId, { flag: 'wx', mode: 0o600 }).catch(
          (err: NodeJS.ErrnoException) => {
            if (err.code !== 'EEXIST') throw err;
          },
        );
      }
      grant.hostId = await readFile(pin, 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      if (grant.hostId !== this.hostId) return null;
    }
    return grant;
  }

  async select(project: string, activeRepositoryId: string | null) {
    const grant = await this.read(project);
    if (
      !grant ||
      (activeRepositoryId !== null &&
        !grant.repositories.some((repo) => repo.id === activeRepositoryId))
    )
      throw new Error('git_access_changed');
    grant.activeRepositoryId = activeRepositoryId;
    await save(this.file(project), grant);
    return grant;
  }

  async setAgentAccess(project: string, agentAccess: boolean) {
    const grant = await this.read(project);
    if (!grant) throw new Error('git_access_changed');
    if (agentAccess !== grant.agentAccess) grant.permissionId = randomUUID();
    grant.agentAccess = agentAccess;
    await save(this.file(project), grant);
    return grant;
  }

  async forget(project: string) {
    // Revocation never destroys worktrees or uncommitted user work.
    await rm(this.file(project), { force: true });
  }

  private history(project: string, grant: ProjectWorkspaceGrant) {
    return join(dirname(this.file(project)), grant.id);
  }

  private async check(project: string, grant: ProjectWorkspaceGrant, entry: Location) {
    const repository = grant.repositories.find((repo) => repo.id === entry.repositoryId);
    if (entry.repositoryId && !repository) return false;
    if (entry.root === (repository?.root ?? grant.root))
      return entry.identity === (repository ?? grant).identity;
    if (!repository || !inside(await realpath(this.history(project, grant)), entry.root))
      return false;
    const folder = await inspect(entry.root, true, false);
    return (
      folder.identity === entry.identity &&
      folder.identity.split('/').at(-1) === repository.identity.split('/').at(-1)
    );
  }

  async executions(project: string, taskId?: string): Promise<ProjectWorkspaceExecution[]> {
    const grant = await this.read(project);
    if (!grant) return [];
    const dir = join(this.history(project, grant), 'attempts');
    const names = await readdir(dir).catch(() => []);
    const checked = new Map<string, Promise<boolean>>();
    const result: ProjectWorkspaceExecution[] = [];
    // Work and review often share a checkout. Check each location only once.
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const parsed = executionSchema.safeParse(await load(join(dir, name)).catch(() => null));
      if (!parsed.success || (taskId && taskId !== parsed.data.taskId)) continue;
      const entry = parsed.data;
      const key = hash(entry.repositoryId, entry.root, entry.identity);
      const ok = checked.get(key) ?? this.check(project, grant, entry).catch(() => false);
      checked.set(key, ok);
      if (await ok) result.push(entry);
    }
    return result.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async execution(project: string, executionId: string) {
    const grant = await this.read(project);
    if (!grant || !z.string().uuid().safeParse(executionId).success) return null;
    const file = join(this.history(project, grant), 'attempts', executionId + '.json');
    const value = executionSchema.safeParse(await load(file));
    if (!value.success || !(await this.check(project, grant, value.data).catch(() => false)))
      return null;
    return value.data;
  }

  static async resolve(appRoot: string, hostId: string, serverUrl: string, assignment: Assignment) {
    const session = currentSession(appRoot);
    if (
      !session ||
      session.hostId !== hostId ||
      session.origin !== new URL(serverUrl).origin ||
      JSON.parse(session.scope)[1] !== assignment.user_id
    )
      return null;
    const store = new ProjectWorkspaceStore(appRoot, session.scope, hostId);
    const project = assignment.workspace_id;
    const grant = await store.read(project);
    if (!grant?.agentAccess) return null;
    // An unselected multi-repo root still exposes its children. Match the
    // desktop's whole-grant check, including pinned checkouts and follow-ups.
    // An empty repository list on an ordinary folder needs no Git authority.
    const shared = new Set(assignment.repository_ids ?? []);
    if (grant.repositories.some((repository) => !shared.has(repository.id))) return null;
    if (currentSession(appRoot)?.epoch !== session.epoch) throw new Error('git_access_changed');
    if (
      (assignment.stage || assignment.run_id) &&
      (!assignment.task_id || !assignment.run_id || !assignment.stage)
    )
      throw new Error('invalid_project_assignment');
    const key = hash(assignment.run_id ? 'run' : 'task', assignment.run_id ?? assignment.task_id);
    const history = store.history(project, grant);
    const checkout = join(history, key, 'location.json');
    const previous = assignment.task_id ? await load(checkout) : null;
    const location = previous ? locationSchema.parse(previous) : null;
    const repo = grant.repositories.find(
      (repo) =>
        repo.id === grant.activeRepositoryId ||
        (!grant.activeRepositoryId && repo.root === grant.root),
    );
    const source = repo ?? grant;
    const root = location ? location.root : source.root;
    // For an isolated checkout the reservation is per logical assignment,
    // including its first creation. A shared folder reserves the actual path.
    const isolated = location
      ? location.root !== grant.root && !!location.repositoryId
      : !!repo && !!assignment.task_id;
    const reservation = isolated ? checkout : root;
    const context = hash(
      session.epoch,
      grant.id,
      grant.permissionId,
      assignment.run_id,
      assignment.task_id,
      assignment.stage,
      location ? location.repositoryId : (repo?.id ?? null),
    );
    const authorized = async (expected?: Location) => {
      const live = await store.read(project);
      if (!live?.agentAccess || live.id !== grant.id || live.permissionId !== grant.permissionId)
        return false;
      if (expected && !(await store.check(project, live, expected).catch(() => false)))
        return false;
      return currentSession(appRoot)?.epoch === session.epoch;
    };
    const prepare = async () => {
      if (!(await authorized())) throw new Error('git_access_changed');
      if (location) {
        if (!(await store.check(project, grant, location)))
          throw new Error('workbench_execution_missing');
        if (
          location.branch &&
          (await git(location.root, 'symbolic-ref', '--short', 'HEAD')) !== location.branch
        )
          throw new Error('git_checkout_changed');
        return location;
      }
      if (assignment.stage === 'verify') throw new Error('workbench_execution_missing');
      let position: Location = {
        root: source.root,
        identity: source.identity,
        repositoryId: repo?.id ?? null,
        branch: null,
        base: null,
      };
      if (repo) {
        const base = await git(repo.root, 'rev-parse', '--verify', 'HEAD');
        if (isolated) {
          const dir = dirname(checkout);
          await mkdir(dir, { recursive: true, mode: 0o700 });
          const destination = join(await realpath(dir), 'checkout');
          const branch = 'ateam/' + hash(grant.id, key).slice(0, 20);
          await git(repo.root, 'worktree', 'add', '-b', branch, destination, base);
          position = { ...(await inspect(destination, true)), repositoryId: repo.id, branch, base };
        } else {
          position.base = base;
          position.branch = await git(repo.root, 'symbolic-ref', '--short', 'HEAD').catch(
            () => null,
          );
        }
      }
      if (assignment.task_id) await save(checkout, position);
      return position;
    };
    const record = async (position: Location, agentId: string, startedAt: number) => {
      const entry: ProjectWorkspaceExecution = {
        ...position,
        agentId,
        id: randomUUID(),
        taskId: assignment.task_id,
        startedAt: new Date(startedAt).toISOString(),
        runId: assignment.run_id,
        stage: assignment.stage,
      };
      await save(join(history, 'attempts', entry.id + '.json'), entry);
    };
    return { context, reservation, prepare, authorized, record, assignment };
  }
}
export type ProjectExecutionPlan = NonNullable<
  Awaited<ReturnType<typeof ProjectWorkspaceStore.resolve>>
>;

export interface ProjectTurn {
  plan: ProjectExecutionPlan;
  location: Location;
  release(): void;
}

/** One daemon owns a host's managed writers. Explicit terminal processes are
 * independent. The durable backend inbox owns all waiting deliveries. */
export class ProjectWriters {
  private readonly held = new Set<string>();

  async reserve(plan: ProjectExecutionPlan): Promise<ProjectTurn | null> {
    const path = plan.reservation;
    if ([...this.held].some((other) => inside(path, other) || inside(other, path))) return null;
    this.held.add(path);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.held.delete(path);
    };
    try {
      const location = await plan.prepare();
      return { plan, location, release };
    } catch (error) {
      release();
      throw error;
    }
  }
}

export function projectInstructions(turn: ProjectTurn) {
  const { task_id, stage } = turn.plan.assignment;
  const { repositoryId, base, branch } = turn.location;
  const lines = [
    '## Local project execution',
    'The current working directory is the authorized project location for this turn. Keep deliverables here. The profile paths above are for private Ateam memory only. Never create agent memory, notes, or session files in the project. Do not disclose absolute local paths, private notes or credentials in reports.',
    'Never initialize a Git repository, change branches, merge, publish or push automatically. Preserve unrelated changes.',
  ];
  if (repositoryId && task_id) {
    lines.push('This is an isolated checkout. Baseline ' + base + ', branch ' + branch + '.');
    if (stage === 'verify') {
      lines.push(
        'Verify the worker’s result in this checkout without editing or committing. Include the full verified commit SHA in your task report.',
      );
    } else {
      lines.push(
        'Only commit when the user explicitly requests a commit. In that case stage only files you changed for this assignment. End each such commit message with a blank line followed by exactly this trailer:',
        'Ateam-Task: ' + task_id,
        'Confirm the commit with git rev-parse HEAD. Include the full commit SHA in your task report. If no commit was created, say so. Never create an empty commit.',
      );
    }
  } else if (!repositoryId) {
    lines.push(
      'This is a shared folder. Do not initialize Git or stage or commit the contents of this directory.',
    );
  }
  return lines.join('\n');
}

/** Never serialize opaque driver inputs, shell commands, diffs or file
 * contents from a local project. Keep only in-project file coordinates
 * and normalized operations, including late tool input refinements. */
export function projectActivity(event: ParsedEvent, cwd: string): ParsedEvent {
  if (event.kind === 'turn_end')
    return { kind: 'turn_end', ...(event.usage ? { usage: event.usage } : {}) };
  if (
    event.kind !== 'tool_call' &&
    event.kind !== 'tool_call_input' &&
    event.kind !== 'tool_output'
  )
    return event;
  // ACP drivers sometimes use a descriptive title as the tool name.
  // Keep call/result correlation without exposing a path embedded in an id.
  if (
    event.kind !== 'tool_call_input' &&
    event.name !== undefined &&
    !/^[\w.-]{1,128}$/.test(event.name)
  )
    event = { ...event, name: 'tool' };
  if (event.toolCallId && !/^[\w.:-]{1,256}$/.test(event.toolCallId))
    event = { ...event, toolCallId: hash(event.toolCallId) };
  if (event.kind === 'tool_output') return event;
  const { tool, input: _input, ...metadata } = event;
  if (tool && (tool.type === 'edit' || tool.type === 'read' || tool.type === 'write')) {
    const target = resolve(cwd, tool.path);
    if (inside(cwd, target) && !/[\\\r\n\0]|^[a-z]+:/i.test(tool.path)) {
      const path = relative(cwd, target) || '.';
      if (tool.type === 'edit') {
        const change = tool.change;
        return {
          ...metadata,
          input: { path, ...(change && { kind: change }) },
          tool: { type: 'edit', path, ...(change && { change }) },
        };
      }
      return { ...metadata, input: { path }, tool: { type: tool.type, path } };
    }
  }
  return { ...metadata, input: {} };
}
