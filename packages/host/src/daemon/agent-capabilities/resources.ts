import { createHash } from 'node:crypto';
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAgentSkillName, MCP_CONFIG_FILENAME, type McpServerConfig } from '@ateam/shared';
import { z } from 'zod';
import {
  AgentCapabilityPackageIdSchema,
  type AgentCapabilitiesErrorCode,
  type AgentCapabilityPackageId,
} from '../../protocol.js';
import type { AgentHomeTemplate, AgentHomeTemplateFile } from '../agent-materialize/template.js';
import { DaemonTypedError } from '../typed-error.js';

const RESOURCES_NAME = 'agent-capabilities';
export const SKILL_RECEIPT = '.ateam-skill-sha256';
export const MCP_RECEIPT = '.ateam-promotion-e2e-sha256';
export const MANAGED_MCP_NAME = 'promotion_e2e';
export const MAX_FILE_BYTES = 128 * 1024;
export const MAX_SKILL_BYTES = 512 * 1024;
export const MAX_SKILL_FILES = 128;

const PackageSchema = z
  .object({
    skills: z.array(z.string().refine(isAgentSkillName)).min(1).max(12),
    mcp: z.array(z.literal(MANAGED_MCP_NAME)).length(1).optional(),
  })
  .strict();

const ManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    packages: z
      .object({
        frontend: PackageSchema,
        backend: PackageSchema,
        qa: PackageSchema,
      })
      .strict(),
  })
  .strict();

export class AgentCapabilitiesError extends DaemonTypedError {
  constructor(
    readonly code: AgentCapabilitiesErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AgentCapabilitiesError';
  }
}

export interface BundledCapabilityOptions {
  resourcesDir?: string;
  platform?: NodeJS.Platform;
  arch?: string;
}

export interface BundledSkill {
  name: string;
  digest: string;
  files: AgentHomeTemplateFile[];
}

export interface BundledCapabilityPackage {
  id: AgentCapabilityPackageId;
  skills: BundledSkill[];
  mcp: string[];
  mcpConfig?: McpServerConfig;
}

export function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

function validatedRegularFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function findResources(options: BundledCapabilityOptions): string {
  const explicit = options.resourcesDir ?? process.env.ATEAM_AGENT_CAPABILITIES_DIR;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const electronResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = explicit
    ? [resolve(explicit)]
    : [
        ...(electronResources ? [join(electronResources, RESOURCES_NAME)] : []),
        join(moduleDir, RESOURCES_NAME),
        resolve(moduleDir, '..', RESOURCES_NAME),
        resolve(moduleDir, '../../../resources/community-capabilities'),
        resolve(moduleDir, '../../../../../resources/community-capabilities'),
      ];
  for (const candidate of candidates) {
    if (
      lstatSync(candidate, { throwIfNoEntry: false })?.isDirectory() &&
      validatedRegularFile(join(candidate, 'manifest.json'))
    )
      return realpathSync(candidate);
  }
  throw new AgentCapabilitiesError(
    'resources_unavailable',
    'Ateam capability bundle is missing on the Agent computer',
  );
}

function readResource(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = fstatSync(fd);
    if (!metadata.isFile() || metadata.size > MAX_FILE_BYTES)
      throw new Error('invalid capability resource file');
    const bounded = Buffer.alloc(metadata.size + 1);
    let length = 0;
    while (length < bounded.length) {
      const count = readSync(fd, bounded, length, bounded.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== metadata.size) throw new Error('capability resource changed while being read');
    const bytes = bounded.subarray(0, length);
    const utf8 = bytes.toString('utf8');
    if (!Buffer.from(utf8).equals(bytes)) throw new Error('invalid capability resource text');
    return utf8;
  } finally {
    closeSync(fd);
  }
}

function readSkill(skillRoot: string, name: string): BundledSkill {
  const files: AgentHomeTemplateFile[] = [];
  let byteCount = 0;
  function walk(path: string, prefix: string): void {
    if (!lstatSync(path).isDirectory()) throw new Error('invalid capability resource directory');
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(entry.name))
        throw new Error('invalid capability resource name');
      const relPath = prefix + entry.name;
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        if (relPath.split('/').length > 5)
          throw new Error('capability resource directory is too deep');
        const count = files.length;
        walk(child, relPath + '/');
        if (files.length === count) throw new Error('empty capability resource directory');
      } else if (entry.isFile()) {
        const content = readResource(child);
        byteCount += Buffer.byteLength(content);
        if (byteCount > MAX_SKILL_BYTES || files.length >= MAX_SKILL_FILES)
          throw new Error('capability resource size limit exceeded');
        files.push({ relPath, content });
      } else {
        throw new Error('capability resources must be regular files or directories');
      }
    }
  }
  walk(join(skillRoot, name), '');
  if (!files.some((file) => file.relPath === 'SKILL.md'))
    throw new Error('missing bundled SKILL.md');
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return { name, files, digest: sha256(JSON.stringify(files)) };
}

export function loadBundledCapabilities(
  options: BundledCapabilityOptions,
): BundledCapabilityPackage[] {
  try {
    const root = findResources(options);
    const manifest = ManifestSchema.parse(JSON.parse(readResource(join(root, 'manifest.json'))));
    const skillRoot = join(root, 'skills');
    if (!lstatSync(skillRoot).isDirectory()) throw new Error('invalid bundled skills directory');
    const skills = new Map<string, BundledSkill>();
    const packages: BundledCapabilityPackage[] = [];
    for (const id of AgentCapabilityPackageIdSchema.options) {
      const entry = manifest.packages[id];
      if (
        new Set(entry.skills).size !== entry.skills.length ||
        (id !== 'qa' && entry.mcp !== undefined)
      )
        throw new Error('invalid bundled capability registration');
      const packageSkills = entry.skills.map((name) => {
        const skill = skills.get(name) ?? readSkill(skillRoot, name);
        skills.set(name, skill);
        return skill;
      });
      const mcp = entry.mcp ?? [];
      const toolDir = join(root, 'promotion-e2e');
      const launcher = join(toolDir, 'start-mcp.sh');
      const useMcp =
        mcp.length &&
        (options.platform ?? process.platform) === 'darwin' &&
        (options.arch ?? process.arch) === 'arm64' &&
        lstatSync(toolDir, { throwIfNoEntry: false })?.isDirectory() &&
        [
          launcher,
          join(toolDir, 'e2e.config.mts'),
          join(toolDir, 'npm-runtime-darwin-arm64.tgz'),
          join(toolDir, 'npm-runtime-darwin-arm64.sha256'),
        ].every(validatedRegularFile);
      packages.push({
        id,
        skills: packageSkills,
        mcp,
        ...(useMcp ? { mcpConfig: { type: 'stdio', command: '/bin/sh', args: [launcher] } } : {}),
      });
    }
    return packages;
  } catch (error) {
    if (error instanceof AgentCapabilitiesError) throw error;
    throw new AgentCapabilitiesError(
      'resources_unavailable',
      'Ateam capability bundle is incomplete or invalid on the Agent computer',
    );
  }
}

export function capabilityHomeTemplate(
  base: AgentHomeTemplate,
  pack: BundledCapabilityPackage,
): AgentHomeTemplate {
  const dirs = new Set([...base.dirs, 'skills']);
  const files = [...base.files];
  for (const skill of pack.skills) {
    const root = `skills/${skill.name}`;
    dirs.add(root);
    for (const file of skill.files) {
      const relPath = `${root}/${file.relPath}`;
      dirs.add(dirname(relPath));
      files.push({ relPath, content: file.content });
    }
    files.push({ relPath: `${root}/${SKILL_RECEIPT}`, content: skill.digest + '\n' });
  }
  if (pack.mcpConfig) {
    files.push(
      {
        relPath: MCP_CONFIG_FILENAME,
        content:
          JSON.stringify({ mcpServers: { [MANAGED_MCP_NAME]: pack.mcpConfig } }, null, 2) + '\n',
      },
      { relPath: MCP_RECEIPT, content: sha256(JSON.stringify(pack.mcpConfig)) + '\n' },
    );
  }
  return { name: pack.id, dirs: [...dirs], files };
}
