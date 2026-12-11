import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { defaultAppRoot } from '@silverhand/shared/app-data-layout';
import { antigravityModelProtocol } from './antigravity-models.js';
import type { RuntimeInfo, RuntimeKind, RuntimeModelsResponse } from '@silverhand/shared';

const LIMIT = 2 * 1024 * 1024;
type Frame = Record<string, any>;
export interface NativeModelListing extends Pick<RuntimeModelsResponse, 'model_names' | 'reasoning_by_model' | 'default_model'> {
  status: 'ok' | 'unsupported' | 'error';
  models: string[];
}
type Listing = NativeModelListing;
const FAILED: Listing = { status: 'error', models: [] };
const UNSUPPORTED: Listing = { status: 'unsupported', models: [] };

function record(value: unknown): Frame {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function modelIds(value: unknown, select: (row: Frame) => unknown[]): string[] {
  if (!Array.isArray(value)) throw new Error('Missing model list');
  const ids = value
    .flatMap((row) => select(record(row)))
    .filter(
      (id): id is string =>
        typeof id === 'string' &&
        id.length > 0 &&
        id.length <= 256 &&
        id.trim() === id &&
        !/[\u0000-\u001f\u007f-\u009f]/u.test(id),
    );
  return [...new Set(ids)].slice(0, 512);
}

/** No prompt is sent: these requests read runtime metadata only. */
function protocol(kind: RuntimeKind, version: string | null) {
  let serial = 1;
  let pending = 1;
  let page = 0;
  const collected: string[] = [];
  const cursors = new Set<string>();
  const rpc = (method: string, params: Frame) => ({ jsonrpc: '2.0', id: ++serial, method, params });
  const initialize = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      // Codex rolls models out by client name, so match the driver's.
      clientInfo: { name: 'silverhand', version: '1.0.0' },
      ...(kind === 'grok' ? { protocolVersion: 1, clientCapabilities: {} } : {}),
    },
  };
  const major = Number(version?.match(/^(\d+)\./u)?.[1]);
  const args =
    kind === 'codex'
      ? ['app-server']
      : kind === 'grok'
        ? ['agent', '--no-leader', 'stdio']
        : kind === 'pi'
          ? ['--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills']
          : ['models', ...(major >= 2 ? ['--standalone'] : [])];
  const first =
    kind === 'pi'
      ? { id: 'silverhand-models', type: 'get_available_models' }
      : kind === 'opencode'
        ? null
        : initialize;
  return {
    args,
    first,
    line(message: Frame, send: (frame: Frame) => void): Listing | undefined {
      if (kind === 'pi') {
        if (message.type !== 'response' || message.id !== 'silverhand-models') return;
        if (message.success !== true)
          return /unknown command|unsupported/iu.test(String(message.error ?? ''))
            ? UNSUPPORTED
            : FAILED;
        return {
          status: 'ok',
          models: modelIds(message.data?.models, (r) =>
            typeof r.provider === 'string' && typeof r.id === 'string'
              ? [`${r.provider}/${r.id}`]
              : [],
          ),
        };
      }
      if (message.id !== pending) return;
      if (message.error) return message.error.code === -32601 ? UNSUPPORTED : FAILED;
      if (kind === 'grok') {
        const rows = message.result?._meta?.modelState?.availableModels;
        return Array.isArray(rows)
          ? { status: 'ok', models: modelIds(rows, (r) => [r.modelId]) }
          : UNSUPPORTED;
      }
      if (pending === 1) {
        send({ jsonrpc: '2.0', method: 'initialized', params: {} });
        const request = rpc('model/list', {});
        pending = request.id;
        send(request);
        return;
      }
      const result = record(message.result);
      const select = (r: Frame) => (r.hidden === true ? [] : [r.model ?? r.id]);
      collected.push(...modelIds(result.data, select));
      if (typeof result.nextCursor === 'string' && result.nextCursor.length > 0) {
        if (++page > 100 || cursors.has(result.nextCursor)) return FAILED;
        cursors.add(result.nextCursor);
        const request = rpc('model/list', { cursor: result.nextCursor });
        pending = request.id;
        send(request);
        return;
      }
      return { status: 'ok', models: [...new Set(collected)].slice(0, 512) };
    },
  };
}

/** A private process group prevents a probe from leaving helpers behind. */
async function terminate(pid: number | undefined): Promise<void> {
  if (!pid) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { timeout: 2000 }, () => resolve());
    });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* Already reaped. */
    }
  }
}

async function openCodeVersion(
  binary: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(binary, ['--version'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    let output = '';
    let bytes = 0;
    let settled = false;
    let closed = false;
    const close = new Promise<void>((done) =>
      child.once('close', () => {
        closed = true;
        done();
      }),
    );
    const finish = (version: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void terminate(child.pid).then(async () => {
        if (!closed) await close;
        resolve(version);
      });
    };
    const timer = setTimeout(() => finish(null), Math.min(5_000, timeoutMs));
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 65_536) finish(null);
        else output += chunk;
      });
    }
    child.on('error', () => finish(null));
    child.on('close', (code) =>
      finish(code === 0 ? (output.match(/\b\d+\.\d+(?:\.\d+)?\b/u)?.[0] ?? null) : null),
    );
  });
}

export async function probeNativeRuntimeModels(
  runtime: RuntimeInfo,
  options: { env?: NodeJS.ProcessEnv; root?: string; timeoutMs?: number } = {},
): Promise<Listing> {
  if (!['codex', 'pi', 'grok', 'opencode', 'antigravity'].includes(runtime.kind)) return UNSUPPORTED;
  if (!runtime.binary || !runtime.installed) return FAILED;
  const deadline = Date.now() + (options.timeoutMs ?? 15_000);
  const root = options.root ?? join(defaultAppRoot(), 'cache', 'model-probes');
  let cwd: string | undefined;
  let agy: Awaited<ReturnType<typeof antigravityModelProtocol>> | undefined;
  try {
    await mkdir(root, { recursive: true, mode: 0o700 });
    cwd = await mkdtemp(join(root, 'probe-'));
    const env: NodeJS.ProcessEnv = {
      ...(options.env ?? process.env),
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    };
    env.PATH = `${dirname(runtime.binary)}${delimiter}${env.PATH ?? ''}`;
    delete env.CLAUDECODE;
    let version = runtime.version;
    if (runtime.kind === 'opencode' && !/^\d+\./u.test(version ?? '')) {
      version = await openCodeVersion(runtime.binary, cwd, env, Math.max(1, deadline - Date.now()));
      // Never start an unknown version's shared background service.
      if (!version) return UNSUPPORTED;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return FAILED;
    if (runtime.kind === 'antigravity') {
      // Use the same interactive account context as the runtime driver under SSH.
      delete env.SSH_CLIENT;
      delete env.SSH_CONNECTION;
      delete env.SSH_TTY;
    }
    if (runtime.kind === 'antigravity') agy = await antigravityModelProtocol(cwd, env.HOME ?? env.USERPROFILE);
    const adapter = agy ?? protocol(runtime.kind, version);
    return await new Promise<Listing>((resolve) => {
      const child = spawn(runtime.binary!, adapter.args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
      let settled = false;
      let output = '';
      let bytes = 0;
      let closed = false;
      const close = new Promise<void>((done) =>
        child.once('close', () => {
          closed = true;
          done();
        }),
      );
      const finish = (result: Listing) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void terminate(child.pid).then(async () => {
          if (!closed) await close;
          resolve(result);
        });
      };
      const timer = setTimeout(() => finish(FAILED), remaining);
      const send = (frame: Frame) => {
        if (!settled)
          child.stdin.write(`${JSON.stringify(frame)}\n`, (error) => {
            if (error) finish(FAILED);
          });
      };
      child.stdin.on('error', () => finish(FAILED));
      child.on('error', () => finish(FAILED));
      child.stderr.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > LIMIT) finish(FAILED);
      });
      child.on('spawn', () => {
        if (adapter.first) send(adapter.first);
        else child.stdin.end();
      });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (settled) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > LIMIT) {
          finish(FAILED);
          return;
        }
        output += chunk;
        if (runtime.kind === 'opencode') return;
        let newline: number;
        while (!settled && (newline = output.indexOf('\n')) >= 0) {
          const line = output.slice(0, newline);
          output = output.slice(newline + 1);
          let frame: Frame;
          try {
            frame = record(JSON.parse(line));
          } catch {
            continue;
          }
          try {
            const result = adapter.line(frame, send);
            if (result) finish(result);
          } catch {
            finish(FAILED);
          }
        }
      });
      child.on('close', (code) => {
        if (runtime.kind === 'opencode' && code === 0) {
          const models = output
            .split(/\r?\n/u)
            .map((s) => s.trim())
            .filter((s) => /^[^\s/]+\/[^\s]+$/u.test(s) && s.length <= 256);
          // OpenCode 2 may finish before its cold provider catalog has loaded.
          finish(
            models.length ? { status: 'ok', models: [...new Set(models)].slice(0, 512) } : FAILED,
          );
        } else finish(FAILED);
      });
    });
  } catch {
    return FAILED;
  } finally {
    try {
      await agy?.cleanup();
    } finally {
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  }
}
