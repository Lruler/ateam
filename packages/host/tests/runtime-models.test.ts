import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntimeModelsProbe } from '../src/runtime-models.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function executable(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'silverhand-models-'));
  dirs.push(dir);
  const path = join(dir, 'traecli');
  await writeFile(path, `#!${process.execPath}\n${body}`, { mode: 0o755 });
  return path;
}

describe('host-local TRAE model catalog', () => {
  it('keeps Claude and TRAE caches and concurrent probes separate', async () => {
    const binary = await executable(`console.log('[{"name":"TRAE-only"}]')`);
    const resolveBinary = vi.fn(async () => binary);
    const fetchModels = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () => new Response(JSON.stringify({ data: [{ id: 'claude-gpt-6-1-sol' }] })),
      );
    const probe = createRuntimeModelsProbe({
      resolveBinary,
      claude: {
        home: dirs.at(-1)!,
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
        fetch: fetchModels,
      },
    });
    const [trae, claude, again] = await Promise.all([
      probe({ runtime: 'trae' }),
      probe({ runtime: 'claude' }),
      probe({ runtime: 'claude', force: true }),
    ]);
    expect(trae.models).toEqual(['TRAE-only']);
    expect(claude).toEqual(again);
    expect(claude.runtime).toBe('claude');
    expect(claude.models).toEqual(['claude-gpt-6-1-sol']);
    await probe({ runtime: 'claude' });
    expect(fetchModels).toHaveBeenCalledTimes(1);
    await probe({ runtime: 'claude', force: true });
    expect(fetchModels).toHaveBeenCalledTimes(2);
    expect(resolveBinary.mock.calls).toEqual([['trae'], ['claude'], ['claude']]);
  });

  it('allows Claude discovery to recover after the configured gateway comes back', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'silverhand-claude-cache-'));
    dirs.push(directory);
    const fetchModels = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('gateway offline'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'recovered-model' }] })));
    const probe = createRuntimeModelsProbe({
      resolveBinary: async () => '/installed/claude',
      claude: {
        home: directory,
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
        fetch: fetchModels,
      },
    });
    await expect(probe({ runtime: 'claude' })).rejects.toThrow('Unable to query Claude models');
    expect((await probe({ runtime: 'claude' })).models).toEqual(['recovered-model']);
    expect(fetchModels).toHaveBeenCalledTimes(2);
  });

  it('executes models --json with closed stdin and returns CLI names, not internal IDs', async () => {
    const binary = await executable(`
      if (JSON.stringify(process.argv.slice(2)) !== '["models","--json"]') process.exit(9);
      process.stdin.resume();
      process.stdin.on('end', () => console.log(JSON.stringify([
        { name: 'Seed-Evolving', config_name: 'Doubao-Seed-Evolving', backend_model: 'private__dev' },
        { name: 'GPT-6.1-Sol' }, { name: 'Seed-Evolving' }
      ])));
    `);
    const probe = createRuntimeModelsProbe({ resolveBinary: async () => binary, now: () => 42 });
    expect(await probe()).toEqual({
      runtime: 'trae',
      models: ['Seed-Evolving', 'GPT-6.1-Sol'],
      detected_at: 42,
    });
  });

  it('coalesces concurrent requests, caches successes, and refreshes on force or expiry', async () => {
    const binary = await executable(`console.log('[{"name":"Seed-Evolving"}]')`);
    const resolveBinary = vi.fn(async () => binary);
    let now = 100;
    const probe = createRuntimeModelsProbe({ resolveBinary, now: () => now });
    const [a, b] = await Promise.all([probe(), probe({ force: true })]);
    expect(a).toEqual(b);
    await probe();
    expect(resolveBinary).toHaveBeenCalledTimes(1);
    await probe({ force: true });
    expect(resolveBinary).toHaveBeenCalledTimes(2);
    now += 30_001;
    await probe();
    expect(resolveBinary).toHaveBeenCalledTimes(3);
  });

  it('treats an empty list as valid and does not invent defaults', async () => {
    const binary = await executable(`console.log('[]')`);
    expect(
      (await createRuntimeModelsProbe({ resolveBinary: async () => binary })()).models,
    ).toEqual([]);
  });

  it.each(['not json', '{}', '[{"config_name":"internal"}]', '[{"name":""}]', '[{"name":123}]'])(
    'rejects malformed model output: %s',
    async (output) => {
      const binary = await executable(`console.log(${JSON.stringify(output)})`);
      await expect(
        createRuntimeModelsProbe({ resolveBinary: async () => binary })(),
      ).rejects.toThrow('model list');
    },
  );

  it('does not cache failures; installing or logging in can be retried', async () => {
    const binary = await executable(`console.log('[{"name":"custom-model"}]')`);
    const resolveBinary = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(binary);
    const probe = createRuntimeModelsProbe({ resolveBinary });
    await expect(probe()).rejects.toThrow('not installed');
    expect((await probe()).models).toEqual(['custom-model']);
  });

  it('does not expose stderr from login or provider errors', async () => {
    const binary = await executable(`console.error('secret-token'); process.exit(1)`);
    await expect(createRuntimeModelsProbe({ resolveBinary: async () => binary })()).rejects.toThrow(
      'Unable to query TRAE models on this computer',
    );
  });

  it('terminates a stalled CLI instead of blocking the form indefinitely', async () => {
    const binary = await executable(`setInterval(() => {}, 1000)`);
    const start = Date.now();
    await expect(
      createRuntimeModelsProbe({ resolveBinary: async () => binary, timeoutMs: 100 })(),
    ).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('bounds CLI output', async () => {
    const binary = await executable(`console.log('x'.repeat(4096))`);
    await expect(
      createRuntimeModelsProbe({ resolveBinary: async () => binary, maxBuffer: 1024 })(),
    ).rejects.toThrow();
  });
});
