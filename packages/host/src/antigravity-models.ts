import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RuntimeModelsResponse } from '@silverhand/shared';

type Frame = Record<string, any>;
type ModelDetails = Pick<
  RuntimeModelsResponse,
  'model_names' | 'reasoning_by_model' | 'default_model'
>;

function optionList(config: Frame | undefined): Frame[] {
  return Array.isArray(config?.options)
    ? config.options.filter((o: Frame) => o && typeof o === 'object')
    : [];
}

// Agy persists even a prompt-free session. Remember the pre-probe directory
// entries so a malformed runtime response cannot remove an existing session.
async function existingEntries(dir: string): Promise<Set<string> | undefined> {
  try {
    return new Set(await readdir(dir));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Set() : undefined;
  }
}

// A new, prompt-free session advertises the current account's models. Agy
// reports thinking levels for the selected model only. Visiting them through
// the same protocol used at startup keeps both pickers faithful to this host.
export async function antigravityModelProtocol(cwd: string, home: string | undefined) {
  const store = home ? join(home, '.gemini', 'antigravity-cli') : undefined;
  const directories = ['conversations', 'brain', 'annotations'] as const;
  const existing = store
    ? await Promise.all(directories.map((dir) => existingEntries(join(store, dir))))
    : [];

  let pending = 1;
  let phase: 'init' | 'new' | 'model' | 'close' = 'init';
  let sessionId: string;
  let defaultModel: string | undefined;
  let visiting: string | undefined;
  let remaining: string[] = [];
  const models: string[] = [];
  const names = new Map<string, string>();
  const reasoning = new Map<string, { supported_efforts: string[] }>();
  return {
    async cleanup() {
      if (
        !store ||
        !sessionId ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(sessionId)
      )
        return;
      const entries = [
        ['.db', '.db-wal', '.db-shm', '.db-journal'].map((suffix) => sessionId + suffix),
        [sessionId],
        [sessionId + '.pbtxt'],
      ];
      if (
        !existing.every((snapshot) => snapshot !== undefined) ||
        entries.some((names, index) => names.some((name) => existing[index]?.has(name)))
      )
        return;
      await Promise.all(
        directories.flatMap((dir, index) =>
          entries[index]!.map((name) =>
            rm(join(store, dir, name), { force: true, recursive: dir === 'brain' }),
          ),
        ),
      );
    },
    args: ['acp'],
    first: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'ateam', version: '1.0.0' },
      },
    },
    line(
      msg: Frame,
      send: (f: Frame) => void,
    ): ({ status: 'ok' | 'error'; models: string[] } & ModelDetails) | undefined {
      if (msg.id !== pending) return;
      if (msg.error) return { status: 'error', models: [] };
      const request = (method: string, params: Frame) =>
        send({ jsonrpc: '2.0', id: ++pending, method, params });
      if (phase === 'init') {
        phase = 'new';
        request('session/new', { cwd, mcpServers: [] });
        return;
      }
      if (phase === 'close') {
        return {
          status: 'ok',
          models,
          model_names: Object.fromEntries(names),
          reasoning_by_model: Object.fromEntries(reasoning),
          default_model: defaultModel,
        };
      }
      const result = msg.result ?? {};
      const opts: Frame[] = Array.isArray(result.configOptions) ? result.configOptions : [];
      const model = opts.find((o) => o?.id === 'model');
      if (phase === 'new') {
        if (typeof result.sessionId !== 'string' || !result.sessionId)
          return { status: 'error', models: [] };
        sessionId = result.sessionId;
        for (const { value, name } of optionList(model)) {
          if (
            typeof value !== 'string' ||
            !value ||
            value.trim() !== value ||
            value.length > 256 ||
            models.includes(value)
          )
            continue;
          models.push(value);
          if (typeof name === 'string' && name.trim() && name.length <= 256) names.set(value, name);
          if (models.length === 512) break;
        }
        defaultModel = models.includes(model?.currentValue) ? model!.currentValue : undefined;
        visiting = defaultModel;
        remaining = models.filter((id) => id !== defaultModel);
      }
      if (visiting !== undefined && model?.currentValue === visiting) {
        const levels = optionList(opts.find((o) => o?.id === 'thought_level'))
          .map((o) => o.value)
          .filter((v): v is string => typeof v === 'string' && /^[a-z][a-z0-9_-]{0,31}$/u.test(v));
        reasoning.set(visiting, { supported_efforts: [...new Set(levels)].slice(0, 32) });
      }
      visiting = remaining.shift();
      if (visiting !== undefined) {
        phase = 'model';
        request('session/set_config_option', { sessionId, configId: 'model', value: visiting });
      } else {
        phase = 'close';
        request('session/close', { sessionId });
      }
    },
  };
}
