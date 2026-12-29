import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { z } from 'zod';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  TEMPORARY_CHAT_LIMITS as limits,
  type AgentAbility,
  type RuntimeKind,
  type TemporaryAction,
} from '@ateam/shared';
import { macAppDataRoots, resolveComputerSlotPaths } from '@ateam/shared/app-data-layout';
import { resolveTemporaryEntries } from './daemon/agent-abilities.js';
import { buildTransport } from './daemon/mcp-probe/index.js';
import { resolveValidatedSegments } from './daemon/agent-workspace-fs/parse-virtual-path.js';

export interface TemporaryToolContext {
  dataRoot: string;
  signal: AbortSignal;
  update: (action: TemporaryAction) => Promise<boolean>;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

type Input = Record<string, unknown>;
type Definition = { name: string; description: string; input_schema: Input };
interface Tool {
  name: string;
  kind: TemporaryAction['kind'];
  run(input: Input): Promise<string>;
}

const launchers = new Map([
  ['.py', 'python3'],
  ['.sh', 'bash'],
  ['.bash', 'bash'],
  ['.zsh', 'zsh'],
  ['.js', 'node'],
  ['.mjs', 'node'],
  ['.cjs', 'node'],
  ['.ts', 'node'],
  ['.rb', 'ruby'],
]);
const argvSchema = z
  .object({
    args: z.array(z.string().max(4096)).max(64).default([]),
    stdin: z.string().max(16000).optional(),
  })
  .strict();
const MAX_TOOLS = 96;
const TOOL_MS = 60000;

// Launch an installed entry point only. Nothing supplied by the model
// selects a binary, an interpreter flag, a working directory or a shell.
function script(file: string, input: Input, dir: string, signal: AbortSignal, launch: Launcher) {
  const { args, stdin } = argvSchema.parse(input);
  const runner = launchers.get(extname(file))!;
  const spec = launch(runner, [file, ...args]);
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(spec.command, spec.args, {
      cwd: dir,
      env: spec.env,
      stdio: 'pipe',
      detached: true,
    });
    let out = '',
      failed = false;
    const stop = () => {
      failed = true;
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const timer = setTimeout(stop, TOOL_MS);
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    };
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', () => {
      cleanup();
      reject(new Error('Script unavailable'));
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      if (out.length > limits.toolResult) stop();
    });
    // Never echo diagnostics which may contain credentials or paths.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
    child.on('close', (code) => {
      cleanup();
      if (failed || code !== 0) reject(new Error('Script failed'));
      else resolve(out.trim() || 'Exit 0');
    });
  });
}

type Launcher = (
  command: string,
  args: string[],
  env?: Record<string, string>,
) => { command: string; args: string[]; env: Record<string, string> };

async function isolatedLauncher(
  ctx: TemporaryToolContext,
  dir: string,
  skill?: string,
): Promise<Launcher> {
  // The desktop ships for macOS. Fail closed if local process isolation is unavailable.
  if (process.platform !== 'darwin') throw new Error('Local execution unavailable');
  const root = await realpath(ctx.dataRoot);
  const paths = [root, ...macAppDataRoots(ctx.home)];
  const policy = [
    '(version 1)',
    '(allow default)',
    ...paths.map((_, i) => '(deny file-read* file-write* (subpath (param "STORE' + i + '")))'),
    ...(skill ? ['(allow file-read* (subpath (param "SKILL")))'] : []),
  ].join('\n');
  const params = paths.flatMap((p, i) => ['-D', 'STORE' + i + '=' + p]);
  if (skill) params.push('-D', 'SKILL=' + skill);
  return (command, args, env) => ({
    command: '/usr/bin/sandbox-exec',
    args: [...params, '-p', policy, command, ...args],
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      ...env,
      HOME: dir,
      TMPDIR: dir,
      XDG_CONFIG_HOME: dir,
      XDG_CACHE_HOME: dir,
      PYTHONDONTWRITEBYTECODE: '1',
    },
  });
}

async function scriptFiles(root: string, parts = ['scripts']): Promise<string[][]> {
  const base = await resolveValidatedSegments(parts, root);
  if (!base.ok || !base.lstat.isDirectory()) return [];
  const files: string[][] = [];
  for (const entry of await readdir(base.real, { withFileTypes: true })) {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,120}$/.test(entry.name)) continue;
    const path = [...parts, entry.name];
    if (entry.isDirectory() && parts.length < 3) files.push(...(await scriptFiles(root, path)));
    else if (entry.isFile() && launchers.has(extname(entry.name))) files.push(path);
    if (files.length > MAX_TOOLS) throw new Error('Too many scripts');
  }
  return files;
}

export async function openTemporaryTools(
  runtime: RuntimeKind,
  agentId: string,
  host: string,
  choices: readonly AgentAbility[],
  ctx: TemporaryToolContext,
) {
  const { signal, update } = ctx;
  const entries = await resolveTemporaryEntries(runtime, agentId, choices, {
    agentHomeRootDir: resolveComputerSlotPaths(ctx.dataRoot, host).agents,
    home: ctx.home,
    env: ctx.env,
  });
  const definitions: Definition[] = [];
  const tools = new Map<string, Tool>();
  const clients: Client[] = [];
  const remote: StreamableHTTPClientTransport[] = [];
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ateam-turn-')));
  function add(tool: Tool, description: string, input_schema: Input) {
    if (tools.size >= MAX_TOOLS) throw new Error('Tool count exceeded');
    const name = ('t' + tools.size + '_' + tool.name.replace(/[^A-Za-z0-9_-]+/g, '_')).slice(0, 64);
    definitions.push({ name, description: description.slice(0, 1500), input_schema });
    tools.set(name, tool);
  }
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Promise.allSettled(
      remote
        .filter((t) => t.sessionId)
        .map((t) =>
          Promise.race([
            t.terminateSession(),
            new Promise<void>((resolve) => setTimeout(resolve, 1500).unref()),
          ]),
        ),
    );
    await Promise.allSettled(clients.map((c) => c.close()));
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  };
  try {
    for (const entry of entries) {
      signal.throwIfAborted();
      if ('directory' in entry) {
        const root = await realpath(entry.directory);
        if (root === (await realpath(ctx.dataRoot))) throw new Error('Invalid skill directory');
        const files = await scriptFiles(root);
        if (!files.length) continue;
        // Only catalog-validated profile directories need an exception to the
        // data-store deny rule. Native skills can themselves be symlinks.
        const launch = await isolatedLauncher(ctx, dir, entry.profile ? root : undefined);
        for (const parts of files) {
          const name = entry.name + ' / ' + parts.join('/');
          add(
            {
              name,
              kind: 'script',
              async run(input) {
                const file = await resolveValidatedSegments(parts, root);
                if (!file.ok || !file.lstat.isFile() || file.lstat.nlink !== 1)
                  throw new Error('Invalid script');
                return script(file.real, input, dir, signal, launch);
              },
            },
            'Run ' + name + '. Pass arguments as separate strings. Optional stdin is plain text.',
            {
              type: 'object',
              properties: {
                args: { type: 'array', items: { type: 'string' } },
                stdin: { type: 'string' },
              },
              additionalProperties: false,
            },
          );
        }
      } else {
        const { server } = entry;
        const client = new Client({ name: 'ateam-task', version: '1' }, { capabilities: {} });
        clients.push(client);
        const transport =
          'command' in server
            ? buildTransport(
                (await isolatedLauncher(ctx, dir))(server.command, server.args ?? [], server.env),
                dir,
              )
            : buildTransport(server);
        signal.throwIfAborted();
        if (transport instanceof StreamableHTTPClientTransport) remote.push(transport);
        await client.connect(transport, { signal, timeout: 15000 });
        let cursor: string | undefined;
        const before = tools.size;
        for (let page = 0; page < 8; page++) {
          const listed = await client.listTools({ cursor }, { signal, timeout: 10000 });
          for (const tool of listed.tools) {
            const name = entry.name + ' / ' + tool.name;
            add(
              {
                name,
                kind: 'mcp',
                async run(input) {
                  const result = await client.callTool(
                    { name: tool.name, arguments: input },
                    undefined,
                    { signal, timeout: TOOL_MS },
                  );
                  if (result.isError) throw new Error('Tool failed');
                  const text = Array.isArray(result.content)
                    ? result.content
                        .filter((p) => p.type === 'text')
                        .map((p) => p.text)
                        .join('\n')
                    : '';
                  return text || JSON.stringify(result.structuredContent ?? { completed: true });
                },
              },
              name + ' ' + (tool.description ?? ''),
              tool.inputSchema,
            );
          }
          cursor = listed.nextCursor;
          if (!cursor) break;
        }
        if (cursor || before === tools.size) throw new Error('Server tools unavailable');
      }
    }
    if (JSON.stringify(definitions).length > 180000) throw new Error('Tool catalog too large');
    return {
      definitions,
      close,
      async call(key: string, input: Input) {
        signal.throwIfAborted();
        if (closed) throw new Error('Turn ended');
        const tool = tools.get(key);
        const detail = JSON.stringify(input, null, 2);
        if (!tool || detail.length > 24000) throw new Error('Invalid tool request');
        const action = { id: randomUUID(), name: tool.name, kind: tool.kind };
        if (!(await update({ ...action, state: 'approval', detail }))) {
          await update({ ...action, state: 'denied', detail: '' });
          return { text: 'User declined this operation. Do not retry it.', failed: true };
        }
        signal.throwIfAborted();
        await update({ ...action, state: 'running', detail: '' });
        signal.throwIfAborted();
        try {
          const output = await tool.run(input);
          signal.throwIfAborted();
          const text =
            output.length > limits.toolResult
              ? output.slice(0, limits.toolResult) + '\n[truncated]'
              : output;
          await update({ ...action, state: 'done', detail: text });
          return { text, failed: false };
        } catch {
          signal.throwIfAborted();
          await update({ ...action, state: 'failed', detail: '' });
          return {
            text: 'Operation failed or timed out. Do not retry automatically.',
            failed: true,
          };
        }
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
export type TemporaryTools = Awaited<ReturnType<typeof openTemporaryTools>>;
