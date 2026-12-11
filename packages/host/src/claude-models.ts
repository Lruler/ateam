import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { RuntimeModelNameSchema } from '@silverhand/shared';

const SettingsSchema = z.object({ env: z.record(z.string()).optional() });
const ModelsPageSchema = z.object({
  data: z.array(z.object({ id: RuntimeModelNameSchema })).max(512),
  has_more: z.boolean().optional(),
  last_id: RuntimeModelNameSchema.nullish(),
});

export interface ClaudeModelsOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxBuffer?: number;
}

/** Host-level CLI configuration only: the selected computer resolves its own
 * user settings and credentials. No gateway address or credential is accepted
 * from the browser or returned in the model catalog. */
async function configuredEnv(options: ClaudeModelsOptions): Promise<NodeJS.ProcessEnv> {
  const inherited = options.env ?? process.env;
  const directory = inherited.CLAUDE_CONFIG_DIR || join(options.home ?? homedir(), '.claude');
  let settings: z.infer<typeof SettingsSchema> = {};
  try {
    settings = SettingsSchema.parse(
      JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8')),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Claude CLI applies user settings.env over shell exports, including empty
  // strings that explicitly unset a provider variable.
  // https://code.claude.com/docs/en/settings-reference#env
  return { ...inherited, ...settings.env };
}

/** A single deadline covers headers, every response body, and pagination. */
async function readPage(
  response: Response,
  maxBytes: number,
): Promise<{ value: unknown; bytes: number }> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Model discovery failed');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error('Model catalog is too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')), bytes: size };
}

/** Anthropic-compatible model discovery, including Ferry's Claude model IDs.
 * A subscription login or another provider without this API is left to the
 * CLI default/manual entry; we never invent official aliases as availability. */
export async function queryClaudeModels(options: ClaudeModelsOptions = {}): Promise<string[]> {
  try {
    const env = await configuredEnv(options);
    if (
      ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(
        (key) => env[key] === '1' || env[key] === 'true',
      )
    ) {
      throw new Error('This provider does not expose the Anthropic models API');
    }
    if (!env.ANTHROPIC_BASE_URL && !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN) {
      throw new Error('No API service configured');
    }
    const url = new URL(env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Unsupported service URL');
    }
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = `${path.endsWith('/v1') ? path : `${path}/v1`}/models`;
    url.hash = '';
    url.searchParams.set('limit', '512');

    const headers = new Headers({
      accept: 'application/json',
      'anthropic-version': '2023-06-01',
      'user-agent': 'silverhand/claude-model-discovery',
    });
    if (env.ANTHROPIC_AUTH_TOKEN) {
      headers.set('authorization', `Bearer ${env.ANTHROPIC_AUTH_TOKEN}`);
    }
    if (env.ANTHROPIC_API_KEY) headers.set('x-api-key', env.ANTHROPIC_API_KEY);
    for (const line of (env.ANTHROPIC_CUSTOM_HEADERS ?? '').split('\n')) {
      if (!line.trim()) continue;
      const separator = line.indexOf(':');
      if (separator < 1) throw new Error('Invalid custom header');
      headers.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    }

    const fetchModels = options.fetch ?? fetch;
    const signal = AbortSignal.timeout(options.timeoutMs ?? 15_000);
    const models = new Set<string>();
    const cursors = new Set<string>();
    let rows = 0;
    let remainingBytes = options.maxBuffer ?? 1_048_576;
    for (;;) {
      const response = await fetchModels(url, {
        headers,
        signal,
        // Never forward a configured service's credentials to a redirect target.
        redirect: 'error',
      });
      const payload = await readPage(response, remainingBytes);
      remainingBytes -= payload.bytes;
      const page = ModelsPageSchema.parse(payload.value);
      rows += page.data.length;
      if (rows > 512) throw new Error('Model catalog is too large');
      for (const row of page.data) models.add(row.id);
      if (!page.has_more) return [...models];
      if (!page.last_id || page.data.length === 0 || cursors.has(page.last_id)) {
        throw new Error('Invalid model pagination');
      }
      cursors.add(page.last_id);
      url.searchParams.set('after_id', page.last_id);
    }
  } catch {
    // Settings, response bodies, URLs, headers and fetch errors may contain
    // credentials. The RPC/HTTP error surface must not expose any of them.
    throw new Error('Unable to query Claude models from the configured service on this computer');
  }
}
