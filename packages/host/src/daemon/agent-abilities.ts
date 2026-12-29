import { constants } from 'node:fs';
import { lstat, open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import {
  AgentAbilitySchema,
  McpServerConfigSchema,
  type McpServerConfig,
  CURRENT_CHROME_MCP_SERVER,
  isCurrentChromeMcpServer,
  parseMcpConfig,
  projectProfileMcpForRuntime,
  runtimeCatalogEntry,
  type AgentAbility,
  type AgentAbilityCatalog,
} from '@ateam/shared';
import type { AgentAbilityCatalogParams } from '../protocol.js';
import { listAgentSkillFiles } from './profile-skills.js';
import { resolveAgentWorkspaceBaseDir } from './agent-workspace-fs/source.js';

type Source = AgentAbility['source'];
type Config = Record<string, unknown>;
const object = (value: unknown): Config =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Config) : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const strings = (value: unknown) => array(value).filter((v): v is string => typeof v === 'string');
const missing = (e: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');
const safeSegment = (name: string) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name);

// Roots are determined on the owning host, never supplied by the renderer. Only inspect
// configuration and entrypoint existence. Discovery does not start a CLI, plugin or MCP.
class Catalog {
  private readonly entries = new Map<string, AgentAbility>();
  private readonly nativeSkills = new Map<string, string>();
  readonly servers = new Map<string, Config>();
  incomplete = false;
  add(kind: AgentAbility['kind'], name: string, source: Source, file?: string) {
    if (kind === 'skill' && /^(?:.*:)?ego-browser$/i.test(name)) return;
    const parsed = AgentAbilitySchema.safeParse({ kind, name, source });
    if (!parsed.success) return;
    // Native configuration layers shadow the same native id. Profile tools have a
    // separate namespace even when the display names are identical.
    const key = [kind, source === 'profile' ? 'profile' : 'native', name].join('/');
    if (this.entries.has(key)) return;
    if (this.entries.size >= 2048) {
      this.incomplete = true;
      return;
    }
    this.entries.set(key, parsed.data);
    if (file && source !== 'project') this.nativeSkills.set(source + '/' + name, file);
    return true;
  }
  skillDirectory(skill: AgentAbility) {
    const file = this.nativeSkills.get(skill.source + '/' + skill.name);
    if (!file) throw new Error('Unknown skill');
    return dirname(file);
  }
  async skillText(skill: AgentAbility) {
    const file = this.nativeSkills.get(skill.source + '/' + skill.name);
    if (skill.kind !== 'skill' || !file) throw new Error('Unknown skill');
    return this.read(file, 65536);
  }
  items() {
    return [...this.entries.values()];
  }

  async optional<T>(read: () => Promise<T>, empty: T): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (!missing(error)) this.incomplete = true;
      return empty;
    }
  }
  // Agent-owned project config cannot redirect discovery to arbitrary files.
  async directory(root: string, ...parts: string[]) {
    return this.optional(async () => {
      let current = root;
      for (const part of ['', ...parts]) {
        current = join(current, part);
        const info = await lstat(current);
        if (!info.isDirectory()) return false;
      }
      return true;
    }, false);
  }
  async read(file: string, limit = 4 * 1024 * 1024): Promise<string> {
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > limit) throw new Error('invalid config');
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  }
  async config(file: string): Promise<Config> {
    return this.optional(async () => {
      const raw = await this.read(file);
      return object(file.endsWith('.toml') ? parseToml(raw) : JSON.parse(raw));
    }, {});
  }
  async skills(root: string, source: Source, disabled = new Set<string>(), plugin?: string) {
    const dirs = await this.optional(() => readdir(root, { withFileTypes: true }), []);
    if (dirs.length > 2048) this.incomplete = true;
    const eligible = dirs
      .filter(
        (d) =>
          !d.name.startsWith('.') &&
          (d.isDirectory() || (source !== 'project' && d.isSymbolicLink())),
      )
      .slice(0, 2048);
    for (let i = 0; i < eligible.length; i += 32) {
      await Promise.all(
        eligible.slice(i, i + 32).map(async (d) => {
          const file = join(root, d.name, 'SKILL.md');
          if (disabled.has(file) || disabled.has(join(root, d.name))) return;
          // Native managers commonly symlink individual user skills. Only stat SKILL.md.
          const present = await this.optional(
            async () => (await (source === 'project' ? lstat : stat)(file)).isFile(),
            false,
          );
          if (present) this.add('skill', plugin ? plugin + ':' + d.name : d.name, source, file);
        }),
      );
    }
  }
  mcp(servers: unknown, source: Source, blocked = new Set<string>(), plugin?: string) {
    for (const [key, value] of Object.entries(object(servers))) {
      const server = object(value);
      if (key.includes(':')) continue;
      const name = plugin ? 'plugin:' + plugin + ':' + key : key;
      if (
        server.enabled === false ||
        server.disabled === true ||
        blocked.has(name) ||
        ![server.command, server.url].some((value) => typeof value === 'string' && value.trim())
      )
        continue;
      if (this.add('mcp', name, source) && source !== 'project')
        this.servers.set(source + '/' + name, server);
    }
  }
  async profile(root: string, runtime: AgentAbilityCatalog['runtime']) {
    for (const node of await this.optional(() => listAgentSkillFiles(root), [])) {
      this.add('skill', node.path.split('/')[1]!, 'profile');
    }
    if (!runtimeCatalogEntry(runtime).supportsProfileMcp) return;
    await this.optional(async () => {
      const parsed = parseMcpConfig(await this.read(join(root, 'mcp.json')));
      if (!parsed.ok) throw new Error('invalid profile');
      projectProfileMcpForRuntime(parsed.config, runtime);
      for (const [name, server] of Object.entries(parsed.config.mcpServers)) {
        if (name === CURRENT_CHROME_MCP_SERVER && isCurrentChromeMcpServer(server)) continue;
        if (this.add('mcp', name, 'profile')) this.servers.set('profile/' + name, server);
      }
    }, undefined);
  }
  async plugins(
    root: string,
    enabled: Config,
    installed?: Config,
    blocked?: Set<string>,
    disabledSkills?: Set<string>,
  ) {
    const plugins = Object.entries(enabled).filter(
      ([, flag]) => flag === true || object(flag).enabled === true,
    );
    if (plugins.length > 128) this.incomplete = true;
    for (const [key] of plugins.slice(0, 128)) {
      const [plugin, market, ...extra] = key.split('@');
      if (!plugin || !market || extra.length || !safeSegment(plugin) || !safeSegment(market))
        continue;
      const base = join(root, 'plugins', 'cache', market, plugin);
      let dir: string;
      if (installed) {
        const install = array(installed[key])
          .map(object)
          .find((i) => i.scope === 'user');
        if (
          typeof install?.installPath !== 'string' ||
          !resolve(install.installPath).startsWith(base + sep)
        )
          continue;
        dir = resolve(install.installPath);
      } else {
        const versions = await this.optional(() => readdir(base, { withFileTypes: true }), []);
        const latest = versions
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
          .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))[0];
        if (!latest) continue;
        dir = join(base, latest.name);
      }
      await this.skills(join(dir, 'skills'), 'plugin', disabledSkills, plugin);
      if (installed) {
        const cfg = await this.config(join(dir, '.mcp.json'));
        this.mcp(cfg.mcpServers ?? cfg, 'plugin', blocked, plugin);
      }
    }
  }

  async codex(home: string, root: string, cwd: string | null) {
    const user = await this.config(join(root, 'config.toml'));
    const project =
      cwd && (await this.directory(cwd, '.codex'))
        ? await this.config(join(cwd, '.codex', 'config.toml'))
        : {};
    const disabled = new Set<string>();
    for (const cfg of [user, project]) {
      for (const rule of array(object(cfg.skills).config).map(object)) {
        if (typeof rule.path !== 'string') continue;
        const path = rule.path.replace(/^~\//, home + '/');
        if (rule.enabled === false) disabled.add(path);
        else if (rule.enabled === true) disabled.delete(path);
      }
    }
    const servers = object(user.mcp_servers);
    const local = object(project.mcp_servers);
    for (const [key, value] of Object.entries(local)) {
      this.mcp({ [key]: { ...object(servers[key]), ...object(value) } }, 'project');
    }
    this.mcp(servers, 'runtime', new Set(Object.keys(local)));
    if (cwd && (await this.directory(cwd, '.agents', 'skills')))
      await this.skills(join(cwd, '.agents', 'skills'), 'project', disabled);
    await this.skills(join(root, 'skills'), 'runtime', disabled);
    await this.skills(join(root, 'skills', '.system'), 'runtime', disabled);
    await this.skills(join(home, '.agents', 'skills'), 'shared', disabled);
    await this.plugins(root, object(user.plugins), undefined, undefined, disabled);
  }

  async claude(home: string, root: string, cwd: string | null) {
    const [global, settings, registry] = await Promise.all([
      this.config(
        root === join(home, '.claude') ? join(home, '.claude.json') : join(root, '.claude.json'),
      ),
      this.config(join(root, 'settings.json')),
      this.config(join(root, 'plugins', 'installed_plugins.json')),
    ]);
    const project = cwd ? object(object(global.projects)[cwd]) : {};
    const overrides =
      cwd && (await this.directory(cwd, '.claude'))
        ? await Promise.all(
            ['settings.json', 'settings.local.json'].map((n) =>
              this.config(join(cwd, '.claude', n)),
            ),
          )
        : [];
    const blocked = new Set(
      [global, settings, project, ...overrides].flatMap((c) => [
        ...strings(c.disabledMcpServers),
        ...strings(c.disabledMcpjsonServers),
      ]),
    );
    this.mcp(project.mcpServers, 'project', blocked);
    if (cwd) {
      const local = await this.config(join(cwd, '.mcp.json'));
      this.mcp(local.mcpServers, 'project', blocked);
      if (await this.directory(cwd, '.claude', 'skills'))
        await this.skills(join(cwd, '.claude', 'skills'), 'project');
    }
    this.mcp(global.mcpServers, 'runtime', blocked);
    this.mcp(settings.mcpServers, 'runtime', blocked);
    await this.skills(join(root, 'skills'), 'runtime');
    await this.skills(join(home, '.agents', 'skills'), 'shared');
    // Project settings may disable an installed user plugin, but must never activate
    // a different user's plugin for inspection.
    const enabled = { ...object(settings.enabledPlugins) };
    for (const settings of overrides)
      for (const [key, value] of Object.entries(object(settings.enabledPlugins))) {
        if (value === false) delete enabled[key];
      }
    await this.plugins(root, enabled, object(registry.plugins), blocked);
  }
}

async function nativeCatalog(
  catalog: Catalog,
  runtime: AgentAbilityCatalog['runtime'],
  cwd: string | null,
  deps: { home?: string; env?: NodeJS.ProcessEnv },
) {
  const home = deps.home ?? homedir();
  const env = deps.env ?? process.env;
  const configRoot = (base: string | undefined, fallback: string) =>
    base && isAbsolute(base) ? resolve(base) : join(home, fallback);
  if (runtime === 'codex') await catalog.codex(home, configRoot(env.CODEX_HOME, '.codex'), cwd);
  if (runtime === 'claude')
    await catalog.claude(home, configRoot(env.CLAUDE_CONFIG_DIR, '.claude'), cwd);
}

// Re-resolve the same enabled native entries, without a project directory.
// Neither paths nor instruction bodies cross the renderer boundary.
export async function readTemporarySkills(
  runtime: AgentAbilityCatalog['runtime'],
  skills: AgentAbility[],
  deps: { home?: string; env?: NodeJS.ProcessEnv } = {},
) {
  if (!skills.length) return [];
  const catalog = new Catalog();
  await nativeCatalog(catalog, runtime, null, deps);
  return Promise.all(skills.map((item) => catalog.skillText(item)));
}

// Authenticated main-process callers only. Never return this map over IPC.
export async function resolveTemporaryEntries(
  runtime: AgentAbilityCatalog['runtime'],
  agentId: string,
  choices: readonly AgentAbility[],
  deps: { agentHomeRootDir: string; home?: string; env?: NodeJS.ProcessEnv },
) {
  const catalog = new Catalog();
  const root = resolveAgentWorkspaceBaseDir({ agent_id: agentId }, deps);
  if (choices.some((c) => c.source === 'profile')) {
    if (!(await catalog.directory(root))) throw new Error('Missing agent');
    await catalog.profile(root, runtime);
  }
  if (choices.some((c) => c.source !== 'profile'))
    await nativeCatalog(catalog, runtime, null, deps);
  return choices.map(
    (
      item,
    ):
      | { name: string; directory: string; profile: boolean }
      | { name: string; server: McpServerConfig } => {
      const { source, name, kind } = item;
      if (
        source === 'project' ||
        !catalog.items().some((c) => c.source === source && c.name === name && c.kind === kind)
      )
        throw new Error('Unavailable selection');
      if (kind === 'skill')
        return {
          name,
          profile: source === 'profile',
          directory:
            source === 'profile' ? join(root, 'skills', name) : catalog.skillDirectory(item),
        };
      const config = catalog.servers.get(source + '/' + name);
      if (!config) throw new Error('Missing server');
      if (source === 'profile') return { name, server: McpServerConfigSchema.parse(config) };
      // Normalize only transport fields. Never promote disabled or unsupported
      // native configurations to a server with broader permissions.
      if (
        config.enabled_tools ||
        config.disabled_tools ||
        config.includeTools ||
        config.excludeTools
      )
        throw new Error('Restricted server');
      const headers = { ...object(config.http_headers), ...object(config.headers) };
      const env = { ...object(config.env) };
      const inherited = deps.env ?? process.env;
      function variable(key: unknown) {
        if (typeof key !== 'string' || !Object.hasOwn(inherited, key) || !inherited[key])
          throw new Error('Missing variable');
        return inherited[key]!;
      }
      for (const key of strings(config.env_vars)) env[key] = variable(key);
      for (const [key, value] of Object.entries(object(config.env_http_headers)))
        headers[key] = variable(value);
      if (config.bearer_token_env_var)
        headers.Authorization = 'Bearer ' + variable(config.bearer_token_env_var);
      const server = config.url
        ? { type: config.type ?? 'http', url: config.url, headers }
        : { type: config.type ?? 'stdio', command: config.command, args: config.args, env };
      return { name, server: McpServerConfigSchema.parse(server) };
    },
  );
}

export async function discoverAgentAbilities(
  params: AgentAbilityCatalogParams,
  deps: {
    agentHomeRootDir: string;
    home?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<AgentAbilityCatalog> {
  const runtime = params.runtime;
  const catalog = new Catalog();
  const root = resolveAgentWorkspaceBaseDir({ agent_id: params.agent_id }, deps);
  const hasHome = await catalog.directory(root);
  if (hasHome) await catalog.profile(root, runtime);
  let cwd = hasHome ? root : null;
  if (params.workspace_id) {
    const project = resolveAgentWorkspaceBaseDir(params, deps);
    if (project !== root)
      cwd =
        hasHome && (await catalog.directory(root, 'workspaces', params.workspace_id))
          ? project
          : null;
  }
  await nativeCatalog(catalog, runtime, cwd, deps);
  return { runtime, items: catalog.items(), incomplete: catalog.incomplete };
}
