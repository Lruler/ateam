import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AgentAbilityCatalogSchema } from '@ateam/shared';
import { AgentAbilityCatalogParamsSchema } from '../src/protocol.js';
import { discoverAgentAbilities, readTemporarySkills } from '../src/daemon/agent-abilities.js';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ateam-abilities-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
async function put(path: string, contents: unknown = 'private skill instructions') {
  const file = join(home, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
}
const discover = (
  runtime: 'codex' | 'claude',
  workspace_id?: string,
  env: NodeJS.ProcessEnv = {},
) =>
  discoverAgentAbilities(
    { agent_id: 'agent1', runtime, workspace_id },
    { home, agentHomeRootDir: join(home, 'agents'), env },
  );
it('excludes obsolete browser skills even when an external app reinstalls them', async () => {
  await put('.agents/skills/ego-browser/SKILL.md');
  await put('.claude/skills/ego-browser/SKILL.md');
  await put('.agents/skills/meego-manage/SKILL.md');
  for (const runtime of ['claude', 'codex'] as const) {
    const result = JSON.stringify(await discover(runtime));
    expect(result).not.toContain('ego-browser');
    expect(result).toContain('meego-manage');
  }
});
const server = { command: 'secret-launcher', env: { TOKEN: 'secret-value' } };

it('preserves profile names and native names, deduplicates shadowed skills and ignores disabled entries', async () => {
  await Promise.all([
    put('agents/agent1/skills/中文技能/SKILL.md'),
    put('agents/agent1/mcp.json', { mcpServers: { demo: server } }),
    put('.agents/skills/duplicate/SKILL.md'),
    put('.codex/skills/duplicate/SKILL.md'),
    put('.agents/skills/shared-only/SKILL.md'),
    put('.codex/skills/hidden/SKILL.md'),
    put('.claude/skills/not-codex/SKILL.md'),
    put('agents/agent2/skills/other/SKILL.md'),
    put(
      '.codex/config.toml',
      `[mcp_servers.demo]
command = "private-command"
[mcp_servers.demo.env]
TOKEN = "secret"
[mcp_servers.off]
url = "https://secret"
enabled=false
[[skills.config]]
path = "~/.codex/skills/hidden/SKILL.md"
enabled=false`,
    ),
  ]);
  const catalog = await discover('codex');
  expect(catalog.incomplete).toBe(false);
  expect(catalog.items).toHaveLength(5);
  expect(catalog.items).toEqual(
    expect.arrayContaining([
      { kind: 'skill', name: '中文技能', source: 'profile' },
      { kind: 'skill', name: 'duplicate', source: 'runtime' },
      { kind: 'skill', name: 'shared-only', source: 'shared' },
      { kind: 'mcp', name: 'demo', source: 'profile' },
      { kind: 'mcp', name: 'demo', source: 'runtime' },
    ]),
  );
  expect(JSON.stringify(catalog)).not.toMatch(/secret|private|TOKEN|SKILL.md|https|launcher/);
});
it('resolves only the approved project, and hides servers overridden as disabled', async () => {
  await Promise.all([
    put('.codex/config.toml', '[mcp_servers.global]\ncommand="private"'),
    put(
      'agents/agent1/workspaces/a/.codex/config.toml',
      '[mcp_servers.global]\nenabled=false\n[mcp_servers.repo]\ncommand="git"',
    ),
    put('agents/agent1/workspaces/a/.agents/skills/review/SKILL.md'),
    put('agents/agent1/workspaces/b/.agents/skills/other/SKILL.md'),
  ]);
  expect((await discover('codex', 'a')).items).toEqual([
    { kind: 'mcp', source: 'project', name: 'repo' },
    { kind: 'skill', source: 'project', name: 'review' },
  ]);
  expect((await discover('codex')).items).toEqual([
    { kind: 'mcp', name: 'global', source: 'runtime' },
  ]);
});
it('includes enabled Claude plugins, symlinked user skills and local MCP without launching anything', async () => {
  const dir = '.claude/plugins/cache/vendor/browser/v1';
  await Promise.all([
    put('.claude/settings.json', {
      enabledPlugins: { 'browser@vendor': true, 'disabled@vendor': false },
    }),
    put('.claude/plugins/installed_plugins.json', {
      plugins: { 'browser@vendor': [{ scope: 'user', installPath: join(home, dir) }] },
    }),
    put(dir + '/.mcp.json', { browser: server }),
    put(dir + '/skills/use/SKILL.md'),
    put('.claude.json', { mcpServers: { abc: server, off: server }, disabledMcpServers: ['off'] }),
    put('.agents/skills/doc/SKILL.md'),
    put('.claude/skills/one/SKILL.md'),
    put('agents/agent1/.mcp.json', { mcpServers: { git: server } }),
  ]);
  await symlink(join(home, '.agents/skills/doc'), join(home, '.claude/skills/doc'));
  const catalog = await discover('claude');
  expect(catalog.items).toHaveLength(6);
  expect(catalog.items).toEqual(
    expect.arrayContaining([
      { kind: 'mcp', name: 'abc', source: 'runtime' },
      { kind: 'mcp', name: 'plugin:browser:browser', source: 'plugin' },
      { kind: 'skill', name: 'browser:use', source: 'plugin' },
      { kind: 'mcp', name: 'git', source: 'project' },
      { kind: 'skill', name: 'doc', source: 'runtime' },
    ]),
  );
  expect(JSON.stringify(catalog)).not.toContain('secret');
});
it('keeps good sources if another is malformed, and rejects unsafe selectors and config links', async () => {
  await Promise.all([
    put('custom/config.toml', 'malformed private config'),
    put('.codex/config.toml', '[mcp_servers.default]\ncommand="ignored"'),
    put('agents/agent1/skills/good/SKILL.md'),
    put('.agents/skills/bad name/SKILL.md'),
    put('sensitive.json', { mcpServers: { secret: server } }),
  ]);
  await symlink(join(home, 'sensitive.json'), join(home, 'agents/agent1/mcp.json'));
  const catalog = await discover('codex', undefined, { CODEX_HOME: join(home, 'custom') });
  expect(catalog.incomplete).toBe(true);
  expect(catalog.items).toEqual([{ kind: 'skill', name: 'good', source: 'profile' }]);
  expect(AgentAbilityCatalogSchema.safeParse({ ...catalog, env: server.env }).success).toBe(false);
  for (const extra of [{ agent_id: '../x' }, { workspace_id: '/tmp' }, { path: 'abc' }]) {
    expect(
      AgentAbilityCatalogParamsSchema.safeParse({ agent_id: 'agent1', runtime: 'codex', ...extra })
        .success,
    ).toBe(false);
  }
});

it('skips disabled plugin services and ignores empty or unsafe server declarations', async () => {
  const dir = '.claude/plugins/cache/vendor/tools/a1';
  await Promise.all([
    put('.claude/settings.json', { enabledPlugins: { 'tools@vendor': true } }),
    put('.claude/plugins/installed_plugins.json', {
      plugins: { 'tools@vendor': [{ scope: 'user', installPath: join(home, dir) }] },
    }),
    put(dir + '/.mcp.json', { tools: server }),
    put('agents/agent1/.claude/settings.local.json', { enabledPlugins: { 'tools@vendor': false } }),
    put('.claude.json', {
      mcpServers: { a: { url: '  ' }, b: { command: '' }, 'bad:name': server, usable: server },
    }),
  ]);
  expect((await discover('claude')).items).toEqual([
    { kind: 'mcp', name: 'usable', source: 'runtime' },
  ]);
});
it('only opens enabled native skill entrypoints selected by name, ignoring project and configuration paths', async () => {
  await put('.claude/skills/example/SKILL.md', 'guide');
  await put('.agents/skills/shared/SKILL.md', 'shared');
  const example = { kind: 'skill', source: 'runtime', name: 'example' } as const;
  expect(
    await readTemporarySkills(
      'claude',
      [example, { ...example, source: 'shared', name: 'shared' }],
      { home, env: {} },
    ),
  ).toEqual(['guide', 'shared']);
  for (const item of [
    { ...example, name: '../settings.json' },
    { ...example, source: 'project' as const },
    { ...example, kind: 'mcp' as const },
  ]) {
    await expect(readTemporarySkills('claude', [item], { home, env: {} })).rejects.toThrow();
  }
});
