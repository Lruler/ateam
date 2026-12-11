import { execFile } from 'node:child_process';
import {
  agentSkillNameFromPath,
  MCP_CONFIG_FILENAME,
  parseMcpConfig,
  PROFILE_FILE_EDIT_LIMIT,
} from '@silverhand/shared';
import type { AgentProfileFileWriteParams } from '../../protocol.js';
import { withProfileFileWrite } from '../profile-file-write-lock.js';
import { resolveAgentDir } from '../agent-materialize/index.js';
import { AgentWorkspaceFsError } from './error.js';
import { isAllowedSegmentName } from './parse-virtual-path.js';
import type { ResolveAgentWorkspaceBaseDeps } from './source.js';

// Node has no openat/renameat API. A short-lived Node process can hold its own cwd
// in each verified directory. Renaming a parent or replacing it with a symlink then
// cannot redirect the leaf read, rename or unlink. The daemon's cwd never changes.
// The script is part of the daemon bundle. User content travels only over stdin.
const profileFileWriter = String.raw`
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { agent_id, skill, leaf, previous, content, limit } = JSON.parse(fs.readFileSync(0, 'utf8'));
function enter(name, create) {
  let dir = fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
  if (!dir && create) {
    try { fs.mkdirSync(name, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    dir = fs.lstatSync(name, { bigint: true });
  }
  if (!dir) return false;
  if (!dir.isDirectory()) process.exit(41);
  process.chdir(name);
  const pinned = fs.statSync('.', { bigint: true });
  if (pinned.dev !== dir.dev || pinned.ino !== dir.ino) process.exit(41);
  return true;
}
function readCurrent() {
  const info = fs.lstatSync(leaf, { bigint: true, throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile()) process.exit(41);
  const fd = fs.openSync(leaf, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || stat.size > limit) process.exit(42);
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!read) break;
      offset += read;
    }
    if (offset !== Number(stat.size)) process.exit(42);
    return bytes.subarray(0, offset);
  } finally { fs.closeSync(fd); }
}
function write() {
  if (!enter(agent_id, false)) process.exit(44);
  if (skill) {
    const create = previous === null && content !== null;
    if (!enter('skills', create) || !enter(skill, create)) {
      if (content === null) return;
      process.exit(42);
    }
  }
  const current = readCurrent();
  const matches = value => value === null ? current === null : current !== null && current.equals(Buffer.from(value));
  if (matches(content)) return;
  if (!matches(previous)) process.exit(42);
  if (content === null) { fs.unlinkSync(leaf); return; }
  const tmp = '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, content, 'utf8'); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, leaf);
  } finally { fs.rmSync(tmp, { force: true }); }
}
try { write(); } catch { process.exitCode = 43; }
`;

export async function writeAgentProfileFile(
  edit: AgentProfileFileWriteParams,
  deps: ResolveAgentWorkspaceBaseDeps,
): Promise<{ ok: true }> {
  const skill = agentSkillNameFromPath(edit.path);
  const isMcp = edit.path === MCP_CONFIG_FILENAME;
  if (
    (!skill && ((!isMcp && edit.path !== 'system_prompt.md') || edit.content === null)) ||
    (isMcp && !parseMcpConfig(edit.content ?? '').ok) ||
    !isAllowedSegmentName(edit.agent_id) ||
    edit.agent_id.includes('/') ||
    [edit.previous, edit.content].some(
      (text) => text !== null && Buffer.byteLength(text) > PROFILE_FILE_EDIT_LIMIT,
    )
  ) {
    throw new AgentWorkspaceFsError('forbidden_path', 'unsupported profile edit');
  }
  const home = resolveAgentDir(edit.agent_id, deps);
  await withProfileFileWrite(
    home,
    () =>
      new Promise<void>((resolve, reject) => {
        const child = execFile(
          process.execPath,
          ['--input-type=commonjs', '-e', profileFileWriter],
          {
            cwd: deps.agentHomeRootDir,
            env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot },
            timeout: 15_000,
            maxBuffer: 4096,
            windowsHide: true,
          },
          (error) => {
            if (!error) {
              resolve();
              return;
            }
            const code =
              error.code === 41
                ? 'forbidden_path'
                : error.code === 42
                  ? 'file_conflict'
                  : error.code === 44
                    ? 'not_found'
                    : 'fs_unavailable';
            reject(new AgentWorkspaceFsError(code, 'profile file could not be saved'));
          },
        );
        // A failed spawn or early refusal may close stdin while our bounded edit is in flight.
        child.stdin?.on('error', () => {});
        child.stdin?.end(
          JSON.stringify({
            ...edit,
            skill,
            leaf: skill ? 'SKILL.md' : edit.path,
            limit: PROFILE_FILE_EDIT_LIMIT,
          }),
        );
      }),
  );
  return { ok: true };
}
