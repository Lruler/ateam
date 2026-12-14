import { execFile } from 'node:child_process';
import { PROFILE_FILE_EDIT_LIMIT } from '@ateam/shared';
import type { AgentHomeTemplateFile } from '../agent-materialize/template.js';
import {
  AgentCapabilitiesError,
  MAX_FILE_BYTES,
  MAX_SKILL_BYTES,
  MAX_SKILL_FILES,
  MCP_RECEIPT,
  SKILL_RECEIPT,
} from './resources.js';

type FileState = { kind: 'missing' } | { kind: 'conflict' } | { kind: 'file'; text: string };
export type SkillState =
  | { kind: 'missing' }
  | { kind: 'conflict' }
  | { kind: 'skill'; digest: string; receipt: string; verifiedLegacy: boolean };

export interface ProfileState {
  skills: Record<string, SkillState>;
  mcp: FileState;
  mcpReceipt: FileState;
}

export interface ProfileChange {
  skills: {
    name: string;
    previous: SkillState;
    files: AgentHomeTemplateFile[];
    digest: string;
    operation: 'adopt' | 'install';
  }[];
  mcp?: { previous: FileState; content: string; digest: string };
}

// Node has no openat/renameat. Like the ordinary profile editor, this short-lived
// helper pins each target directory through its cwd before touching its children.
// Paths and resource content come from the daemon's validated bundle, never the UI.
const profileTool = String.raw`
const fs = require('node:fs');
const { dirname } = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { agentId, names, change, limits, skillReceipt, mcpReceipt } = JSON.parse(fs.readFileSync(0, 'utf8'));
const lstat = path => fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
const cwdStat = () => fs.statSync('.', { bigint: true });
const sameInode = (a, b) => a.dev === b.dev && a.ino === b.ino;
const equivalent = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const invalid = code => { throw Object.assign(new Error(), { profileCode: code }); };
const permissionDenied = error => error.code === 'EACCES' || error.code === 'EPERM';
const legacyReceipt = '.promotion-knowledge-sha256';

function enter(name, expected) {
  if (!expected?.isDirectory()) invalid(41);
  process.chdir(name);
  if (!sameInode(cwdStat(), expected)) invalid(41);
}

function inDirectory(name, stat, work) {
  const parent = cwdStat();
  enter(name, stat);
  try {
    return work();
  } finally {
    enter('..', parent);
  }
}

function readLeaf(name, limit) {
  const info = lstat(name);
  if (!info) return { kind: 'missing' };
  if (!info.isFile() || info.size > limit) return { kind: 'conflict' };
  let fd;
  try {
    fd = fs.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const pinned = fs.fstatSync(fd, { bigint: true });
    if (!pinned.isFile() || !sameInode(pinned, info) || pinned.size !== info.size) return { kind: 'conflict' };
    const bytes = Buffer.alloc(Number(pinned.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) break;
      offset += count;
    }
    if (offset !== Number(pinned.size)) return { kind: 'conflict' };
    const read = bytes.subarray(0, offset);
    const text = read.toString('utf8');
    return Buffer.from(text).equals(read) ? { kind: 'file', text } : { kind: 'conflict' };
  } catch (error) {
    if (error.code === 'ELOOP' || error.code === 'ENOENT' || permissionDenied(error)) return { kind: 'conflict' };
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readSkill(name, info = lstat(name)) {
  if (!info) return { kind: 'missing' };
  if (!info.isDirectory()) return { kind: 'conflict' };
  return inDirectory(name, info, () => {
    const files = [];
    let byteCount = 0;
    function walk(prefix, depth) {
      if (depth > 5) return false;
      for (const file of fs.readdirSync('.').sort()) {
        if (prefix === '' && (file === skillReceipt || file === legacyReceipt)) continue;
        if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file)) return false;
        const relPath = prefix + file;
        const stat = lstat(file);
        if (stat?.isDirectory()) {
          const count = files.length;
          if (!inDirectory(file, stat, () => walk(relPath + '/', depth + 1)) || files.length === count) return false;
        } else {
          const contents = readLeaf(file, limits.file);
          if (contents.kind !== 'file') return false;
          byteCount += Buffer.byteLength(contents.text);
          if (byteCount > limits.skill || files.length >= limits.files) return false;
          files.push({ relPath, content: contents.text });
        }
      }
      return true;
    }
    if (!walk('', 0)) return { kind: 'conflict' };
    const receipt = readLeaf(skillReceipt, 128);
    if (receipt.kind === 'conflict') return { kind: 'conflict' };
    const saved = receipt.text?.trim() ?? '';
    const verifiedLegacy = !saved && checkLegacyReceipt(files);
    files.sort((a, b) => a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0);
    return {
      kind: 'skill',
      digest: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
      receipt: saved,
      verifiedLegacy,
    };
  });
}

function checkLegacyReceipt(files) {
  // The previous knowledge installer hashed each relative POSIX path followed
  // by NUL and the file's binary SHA-256. The sorted DFS matches pathlib's
  // component order. The legacy receipt's second line is not used.
  const legacy = readLeaf(legacyReceipt, 4096);
  const expected = legacy.text?.split(/\r?\n/, 1)[0];
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) || !files.some(file => file.relPath === 'SKILL.md'))
    return false;
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.relPath + '\0');
    hash.update(createHash('sha256').update(file.content).digest());
  }
  return hash.digest('hex') === expected;
}

function inspect() {
  const skillsDir = lstat('skills');
  const skills = skillsDir
    ? inDirectory('skills', skillsDir, () => Object.fromEntries(names.map(name => {
        try {
          return [name, readSkill(name)];
        } catch (error) {
          if (permissionDenied(error)) return [name, { kind: 'conflict' }];
          throw error;
        }
      })))
    : Object.fromEntries(names.map(name => [name, { kind: 'missing' }]));
  return { skills, mcp: readLeaf('mcp.json', limits.mcp), mcpReceipt: readLeaf(mcpReceipt, 128) };
}

function replaceLeaf(name, text) {
  const temp = '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
  try { fs.renameSync(temp, name); } finally { fs.rmSync(temp, { force: true }); }
}

function installSkill(plan) {
  const info = lstat(plan.name);
  if (!equivalent(readSkill(plan.name, info), plan.previous)) invalid(42);
  if (plan.operation === 'adopt') {
    // Explicit adoption of identical bytes writes only the Ateam ownership receipt.
    inDirectory(plan.name, info, () => replaceLeaf(skillReceipt, plan.digest + '\n'));
    return;
  }
  const staged = fs.mkdtempSync('.ateam-skill-');
  const backup = '.ateam-old-' + randomUUID();
  let rollback = false;
  try {
    for (const file of plan.files) {
      const path = staged + '/' + file.relPath;
      fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path, file.content, { mode: 0o600, flag: 'wx' });
    }
    fs.writeFileSync(staged + '/' + skillReceipt, plan.digest + '\n', { mode: 0o600, flag: 'wx' });
    if (plan.previous.kind === 'skill') {
      fs.renameSync(plan.name, backup);
      rollback = true;
      if (!equivalent(readSkill(backup), plan.previous)) invalid(42);
    }
    if (lstat(plan.name)) invalid(42);
    fs.renameSync(staged, plan.name);
    if (rollback) {
      rollback = false;
      fs.rmSync(backup, { force: true, recursive: true });
    }
  } finally {
    if (rollback && !lstat(plan.name)) fs.renameSync(backup, plan.name);
    fs.rmSync(staged, { force: true, recursive: true });
  }
}

function install(plan) {
  const profile = inspect();
  for (const skill of plan.skills)
    if (!equivalent(profile.skills[skill.name], skill.previous)) invalid(42);
  if (plan.mcp && (!equivalent(profile.mcp, plan.mcp.previous) || profile.mcpReceipt.kind === 'conflict')) invalid(42);
  if (plan.skills.length) {
    if (!lstat('skills')) fs.mkdirSync('skills', { mode: 0o700 });
    inDirectory('skills', lstat('skills'), () => {
      for (const skill of plan.skills) installSkill(skill);
    });
  }
  if (plan.mcp) {
    const current = readLeaf('mcp.json', limits.mcp);
    if (!equivalent(current, plan.mcp.previous)) invalid(42);
    if (current.text !== plan.mcp.content) replaceLeaf('mcp.json', plan.mcp.content);
    replaceLeaf(mcpReceipt, plan.mcp.digest + '\n');
  }
}

try {
  const home = lstat(agentId);
  if (!home) invalid(44);
  enter(agentId, home);
  if (change) install(change);
  process.stdout.write(JSON.stringify(inspect()));
} catch (error) {
  process.exitCode = error.profileCode ?? 43;
}
`;

export function useProfileTool(
  root: string,
  agentId: string,
  names: string[],
  change?: ProfileChange,
): Promise<ProfileState> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['--input-type=commonjs', '-e', profileTool],
      {
        cwd: root,
        env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot },
        timeout: 15_000,
        maxBuffer: 2 * PROFILE_FILE_EDIT_LIMIT,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          const code =
            error.code === 41
              ? 'forbidden_path'
              : error.code === 44
                ? 'not_found'
                : 'fs_unavailable';
          const message =
            error.code === 42
              ? 'The Agent profile changed during installation. Refresh its capability list and try again.'
              : 'The capability manager could not access the Agent profile.';
          reject(new AgentCapabilitiesError(code, message));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as ProfileState);
        } catch {
          reject(
            new AgentCapabilitiesError(
              'fs_unavailable',
              'Could not read capability installation status',
            ),
          );
        }
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(
      JSON.stringify({
        agentId,
        names,
        change,
        skillReceipt: SKILL_RECEIPT,
        mcpReceipt: MCP_RECEIPT,
        limits: {
          file: MAX_FILE_BYTES,
          skill: MAX_SKILL_BYTES,
          files: MAX_SKILL_FILES,
          mcp: PROFILE_FILE_EDIT_LIMIT,
        },
      }),
    );
  });
}
