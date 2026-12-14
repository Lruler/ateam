import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { RuntimeModelNameSchema, type RuntimeModelsResponse } from '@ateam/shared';
import { resolveRuntimeBinary } from './runtimes.js';
import { probeNativeRuntimeModels } from './native-runtime-models.js';
import { queryClaudeModels, type ClaudeModelsOptions } from './claude-models.js';

const TraeModelsSchema = z.array(z.object({ name: RuntimeModelNameSchema })).max(512);

interface ProbeOptions {
  resolveBinary?: (runtime: RuntimeModelsResponse['runtime']) => Promise<string | null>;
  claude?: ClaudeModelsOptions;
  now?: () => number;
  timeoutMs?: number;
  maxBuffer?: number;
}

/** One cache per daemon process, using that computer's executable and login.
 * Failures are never cached; force skips a completed cache, but joins an active
 * query to avoid launching several login/network requests for the same host. */
export function createRuntimeModelsProbe(options: ProbeOptions = {}) {
  const resolve = options.resolveBinary ?? resolveRuntimeBinary;
  const now = options.now ?? Date.now;
  const cached = new Map<string, RuntimeModelsResponse>();
  const pending = new Map<string, Promise<RuntimeModelsResponse>>();

  async function queryTrae(): Promise<string[]> {
    const binary = await resolve('trae');
    if (!binary) throw new Error('TRAE CLI is not installed on this computer');
    const stdout = await new Promise<string>((accept, reject) => {
      const child = execFile(
        binary,
        ['models', '--json'],
        {
          encoding: 'utf8',
          timeout: options.timeoutMs ?? 15_000,
          maxBuffer: options.maxBuffer ?? 1_048_576,
          killSignal: 'SIGKILL',
          windowsHide: true,
        },
        (error, output) => {
          // CLI errors can contain login URLs or provider secrets. Neither
          // stderr nor the execFile error (which embeds stderr) leaves here.
          if (error) reject(new Error('Unable to query TRAE models on this computer'));
          else accept(output);
        },
      );
      child.stdin?.end();
    });
    let models: string[];
    try {
      // `name` is the public --model value. config_name/backend_model may name
      // internal provider aliases and must not replace the CLI's public name.
      models = [...new Set(TraeModelsSchema.parse(JSON.parse(stdout)).map((row) => row.name))];
    } catch {
      throw new Error('TRAE model list has an unsupported format');
    }
    return models;
  }

  async function query(
    runtime: RuntimeModelsResponse['runtime'],
    cacheKey: string,
    request: { force?: boolean; env?: NodeJS.ProcessEnv },
  ): Promise<RuntimeModelsResponse> {
    let metadata: Pick<
      RuntimeModelsResponse,
      'model_names' | 'reasoning_by_model' | 'default_model'
    > = {};
    let models: string[];
    if (runtime === 'claude') {
      if (!(await resolve('claude'))) {
        throw new Error('Claude Code is not installed on this computer');
      }
      models = await queryClaudeModels(options.claude);
    } else if (runtime === 'trae') {
      models = await queryTrae();
    } else {
      const binary = await resolve(runtime);
      if (!binary) throw new Error('This runtime is not installed on this computer');
      const listing = await probeNativeRuntimeModels(
        {
          kind: runtime,
          binary,
          installed: true,
          state: 'present',
          reason: 'resolved',
          version: null,
        },
        {
          env: request.env,
          timeoutMs: options.timeoutMs,
        },
      );
      if (listing.status !== 'ok') {
        throw new Error('Unable to query models from this runtime');
      }
      const { status: _status, models: nativeModels, ...details } = listing;
      models = nativeModels;
      metadata = details;
    }
    const result: RuntimeModelsResponse = { runtime, models, ...metadata, detected_at: now() };
    cached.set(cacheKey, result);
    return result;
  }

  return (
    request: {
      runtime?: RuntimeModelsResponse['runtime'];
      force?: boolean;
      env?: NodeJS.ProcessEnv;
    } = {},
  ): Promise<RuntimeModelsResponse> => {
    const runtime = request.runtime ?? 'trae';
    const cacheKey = createHash('sha256')
      .update(JSON.stringify([runtime, request.env ?? null]))
      .digest('hex');
    const active = pending.get(cacheKey);
    if (active) return active;
    const previous = cached.get(cacheKey);
    if (!request.force && previous && now() - previous.detected_at < 30_000) {
      return Promise.resolve(previous);
    }
    const next = query(runtime, cacheKey, request).finally(() => {
      pending.delete(cacheKey);
    });
    pending.set(cacheKey, next);
    return next;
  };
}

export const probeRuntimeModels = createRuntimeModelsProbe();
