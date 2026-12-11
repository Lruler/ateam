import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queryClaudeModels } from '../src/claude-models.js';

const directories: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function home(settings?: unknown) {
  const directory = await mkdtemp(join(tmpdir(), 'silverhand-claude-models-'));
  directories.push(directory);
  if (settings !== undefined) {
    await mkdir(join(directory, '.claude'));
    await writeFile(join(directory, '.claude', 'settings.json'), JSON.stringify(settings));
  }
  return directory;
}

const jsonResponse = (value: unknown) => new Response(JSON.stringify(value));
const errorMessage = 'Unable to query Claude models from the configured service on this computer';

describe('Claude models from the configured service', () => {
  it('uses user settings over shell exports and returns only service model IDs', async () => {
    const directory = await home({
      model: 'not-a-catalog-entry',
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790',
        ANTHROPIC_AUTH_TOKEN: 'local-test-token',
        ANTHROPIC_API_KEY: 'local-test-key',
      },
    });
    const fetchModels = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        data: [
          { id: 'claude-gpt-6-1-sol', display_name: 'GPT 6.1', private_key: 'not-returned' },
          { id: 'claude-gpt-6-astra-max[1m]' },
          { id: 'claude-gpt-6-1-sol' },
        ],
      }),
    );
    const result = await queryClaudeModels({
      home: directory,
      env: { ANTHROPIC_BASE_URL: 'https://wrong.invalid', ANTHROPIC_AUTH_TOKEN: 'wrong-token' },
      fetch: fetchModels,
    });
    expect(result).toEqual(['claude-gpt-6-1-sol', 'claude-gpt-6-astra-max[1m]']);
    const [url, init] = fetchModels.mock.calls[0]!;
    expect(String(url)).toBe('http://127.0.0.1:8790/v1/models?limit=512');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer local-test-token');
    expect(headers.get('x-api-key')).toBe('local-test-key');
    expect(init?.redirect).toBe('error');
  });

  it('honors CLAUDE_CONFIG_DIR, gateway path prefixes, and custom routing headers', async () => {
    const directory = await home();
    await writeFile(
      join(directory, 'settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790/anthropic/v1/',
          ANTHROPIC_CUSTOM_HEADERS: 'X-Route: team-models\nX-Other: value:with:colon',
        },
      }),
    );
    const fetchModels = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ data: [] }));
    expect(
      await queryClaudeModels({ env: { CLAUDE_CONFIG_DIR: directory }, fetch: fetchModels }),
    ).toEqual([]);
    const [url, init] = fetchModels.mock.calls[0]!;
    expect(String(url)).toBe('http://127.0.0.1:8790/anthropic/v1/models?limit=512');
    expect(new Headers(init?.headers).get('x-route')).toBe('team-models');
    expect(new Headers(init?.headers).get('x-other')).toBe('value:with:colon');
  });

  it('loads changed settings on the next query instead of retaining the old provider', async () => {
    const directory = await home({ env: { ANTHROPIC_BASE_URL: 'https://first.invalid' } });
    const urls: string[] = [];
    const fetchModels = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      urls.push(String(url));
      return jsonResponse({ data: [{ id: urls.length === 1 ? 'first-model' : 'second-model' }] });
    });
    const options = { home: directory, env: {}, fetch: fetchModels };
    expect(await queryClaudeModels(options)).toEqual(['first-model']);
    await writeFile(
      join(directory, '.claude', 'settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://second.invalid',
        },
      }),
    );
    expect(await queryClaudeModels(options)).toEqual(['second-model']);
    expect(urls).toEqual([
      'https://first.invalid/v1/models?limit=512',
      'https://second.invalid/v1/models?limit=512',
    ]);
  });

  it('uses API credentials from the environment when user settings are absent', async () => {
    const fetchModels = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [{ id: 'actual-api-model' }] }));
    expect(
      await queryClaudeModels({
        home: await home(),
        env: { ANTHROPIC_API_KEY: 'test-key' },
        fetch: fetchModels,
      }),
    ).toEqual(['actual-api-model']);
    expect(String(fetchModels.mock.calls[0]![0])).toBe(
      'https://api.anthropic.com/v1/models?limit=512',
    );
  });

  it('follows pagination and deduplicates IDs without inventing defaults', async () => {
    const requests: string[] = [];
    const fetchModels = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      requests.push(String(url));
      return jsonResponse(
        requests.length === 1
          ? { data: [{ id: 'a' }], has_more: true, last_id: 'a' }
          : { data: [{ id: 'a' }, { id: 'b' }], has_more: false },
      );
    });
    expect(
      await queryClaudeModels({
        home: await home(),
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
        fetch: fetchModels,
      }),
    ).toEqual(['a', 'b']);
    expect(new URL(requests[1]!).searchParams.get('after_id')).toBe('a');
  });

  it.each([
    {},
    { data: [{ id: '' }] },
    { data: [{ id: 5 }] },
    { data: [{ id: 'x'.repeat(257) }] },
    { data: Array.from({ length: 513 }, () => ({ id: 'model' })) },
    { data: [{ id: 'a' }], has_more: true },
    { data: [], has_more: true, last_id: 'a' },
    { data: [{ id: 'a' }], has_more: true, last_id: 'a' },
  ])(
    'rejects malformed or looping model catalogs without exposing their contents',
    async (payload) => {
      const fetchModels = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => jsonResponse(payload));
      await expect(
        queryClaudeModels({
          home: await home(),
          env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
          fetch: fetchModels,
        }),
      ).rejects.toThrow(errorMessage);
      expect(fetchModels.mock.calls.length).toBeLessThanOrEqual(2);
    },
  );

  it('does not substitute public models when no API service is configured', async () => {
    const fetchModels = vi.fn<typeof fetch>();
    await expect(
      queryClaudeModels({ home: await home(), env: {}, fetch: fetchModels }),
    ).rejects.toThrow(errorMessage);
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it('honors an explicit unset and does not probe the wrong provider', async () => {
    const fetchModels = vi.fn<typeof fetch>();
    const directory = await home({ env: { ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '' } });
    await expect(
      queryClaudeModels({
        home: directory,
        env: { ANTHROPIC_BASE_URL: 'https://old.invalid', ANTHROPIC_AUTH_TOKEN: 'old-token' },
        fetch: fetchModels,
      }),
    ).rejects.toThrow(errorMessage);
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it.each(['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'])(
    'does not offer an unrelated Anthropic catalog for %s',
    async (provider) => {
      const fetchModels = vi.fn<typeof fetch>();
      await expect(
        queryClaudeModels({
          home: await home(),
          env: { [provider]: '1', ANTHROPIC_API_KEY: 'unused' },
          fetch: fetchModels,
        }),
      ).rejects.toThrow(errorMessage);
      expect(fetchModels).not.toHaveBeenCalled();
    },
  );

  it('sanitizes malformed settings, HTTP failures and transport errors', async () => {
    const directory = await home({});
    const fetchModels = vi.fn<typeof fetch>();
    const options = {
      home: directory,
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
      fetch: fetchModels,
    };
    await writeFile(join(directory, '.claude', 'settings.json'), '{ secret-token');
    await expect(queryClaudeModels(options)).rejects.toThrow(errorMessage);
    expect(fetchModels).not.toHaveBeenCalled();
    await writeFile(join(directory, '.claude', 'settings.json'), '{}');
    fetchModels.mockResolvedValueOnce(new Response('secret-token', { status: 401 }));
    await expect(queryClaudeModels(options)).rejects.toThrow(errorMessage);
    fetchModels.mockRejectedValueOnce(new Error('secret-token in URL or header'));
    await expect(queryClaudeModels(options)).rejects.toThrow(errorMessage);
  });

  it('bounds response bytes before JSON parsing', async () => {
    await expect(
      queryClaudeModels({
        home: await home(),
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
        maxBuffer: 100,
        fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1024))),
      }),
    ).rejects.toThrow(errorMessage);
  });

  it('applies the response byte budget across all pages', async () => {
    const firstPage = { data: [{ id: 'a' }], has_more: true, last_id: 'a' };
    const fetchModels = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(firstPage))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 'b' }], has_more: false }));
    await expect(
      queryClaudeModels({
        home: await home(),
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8790' },
        maxBuffer: Buffer.byteLength(JSON.stringify(firstPage)),
        fetch: fetchModels,
      }),
    ).rejects.toThrow(errorMessage);
    expect(fetchModels).toHaveBeenCalledTimes(2);
  });

  it('never follows a redirect with the configured credentials', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url!);
      response.writeHead(302, { location: '/credential-sink' });
      response.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No HTTP fixture address');
    await expect(
      queryClaudeModels({
        home: await home(),
        env: {
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
          ANTHROPIC_AUTH_TOKEN: 'test-token',
        },
      }),
    ).rejects.toThrow(errorMessage);
    expect(requests).toEqual(['/v1/models?limit=512']);
  });

  it.each([false, true])(
    'times out a real HTTP service stalled before/after headers: %s',
    async (headersSent) => {
      const server = createServer((_request, response) => {
        if (headersSent) {
          response.writeHead(200);
          response.write('{');
        }
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No HTTP fixture address');
      const start = Date.now();
      await expect(
        queryClaudeModels({
          home: await home(),
          env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}` },
          timeoutMs: 80,
        }),
      ).rejects.toThrow(errorMessage);
      expect(Date.now() - start).toBeLessThan(3000);
    },
  );
});
