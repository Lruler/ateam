import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isAgentSkillName, type AgentWorkspaceTreeNode } from '@silverhand/shared';
import {
  parseAndResolveVirtualPath,
  resolveValidatedSegments,
} from './agent-workspace-fs/parse-virtual-path.js';
import { AgentWorkspaceFsError } from './agent-workspace-fs/error.js';

export async function listAgentSkillFiles(
  home: string,
  forPrompt = false,
): Promise<AgentWorkspaceTreeNode[]> {
  const dir = await parseAndResolveVirtualPath('skills', home);
  if (!dir.ok) {
    if (dir.code === 'not_found') return [];
    throw new AgentWorkspaceFsError(dir.code, 'unsafe skills directory');
  }
  if (!dir.lstat.isDirectory()) return [];
  const entries = await readdir(dir.real, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isDirectory() && isAgentSkillName(entry.name))
    .map((entry) => entry.name)
    .sort();
  const nodes: AgentWorkspaceTreeNode[] = [];
  for (const name of names) {
    try {
      const file = await resolveValidatedSegments([name, 'SKILL.md'], dir.real);
      if (!file.ok || !file.lstat.isFile()) continue;
      nodes.push({
        path: 'skills/' + name + '/SKILL.md',
        kind: 'file',
        size: file.lstat.size,
        mtime: file.lstat.mtimeMs,
      });
      if (forPrompt && nodes.length > 40) break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!forPrompt && code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
  }
  return nodes;
}

export async function profileSkillInstructions(home: string): Promise<string> {
  // Optional skills must not prevent an agent from starting. The settings page surfaces I/O errors.
  const files = await listAgentSkillFiles(home, true).catch(() => []);
  if (!files.length) return '';
  const paths = files.slice(0, 40).map((file) => JSON.stringify(join(home, file.path)));
  const hint =
    files.length > 40
      ? '\nFind additional skills under ' + JSON.stringify(join(home, 'skills')) + '.'
      : '';
  return (
    '## Agent skills\nRead the relevant SKILL.md before doing that work.\n' +
    paths.join('\n') +
    hint
  );
}
