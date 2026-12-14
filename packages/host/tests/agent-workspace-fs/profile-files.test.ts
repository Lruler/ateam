import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildSystemPromptFor } from '@ateam/shared';
import {
  listAgentWorkspaceTree,
  writeAgentProfileFile,
} from '../../src/daemon/agent-workspace-fs/index.js';
import { buildPromptContextFromRuntimeStartOptions } from '../../src/daemon/prompt-context.js';
import { resolveRuntimeStartPaths } from '../../src/daemon/runtime-start-resolve.js';
import {
  testRuntimeStartResolveDeps,
  testStartOptions,
} from '../_helpers/runtime-start-options.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'profile-files-'));
  await Promise.all(['a', 'b'].map((id) => mkdir(join(root, id))));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const edit = (path: string, previous: string | null, content: string | null, id = 'a') =>
  writeAgentProfileFile({ agent_id: id, path, previous, content }, { agentHomeRootDir: root });
const skill = 'skills/需求分析/SKILL.md';
async function prompt(scope: 'agent' | 'conversation', agentId = 'a') {
  const options =
    scope === 'agent'
      ? testStartOptions({ sessionScope: 'agent', agentId })
      : testStartOptions({ agentId });
  const context = await buildPromptContextFromRuntimeStartOptions(
    await resolveRuntimeStartPaths(
      options,
      testRuntimeStartResolveDeps({ agentHomeRootDir: root }),
    ),
  );
  return buildSystemPromptFor('claude', context);
}

describe('agent configuration on its owning host', () => {
  it('includes only this agent’s prompt and Skill in both kinds of runtime start', async () => {
    await edit('system_prompt.md', null, '验收职责 913');
    await edit(skill, null, '需求检查指令');
    await edit('skills/他人专用/SKILL.md', null, '其他指令', 'b');
    for (const scope of ['agent', 'conversation'] as const) {
      const actual = await prompt(scope);
      expect(actual).toContain('验收职责 913');
      expect(actual).toContain(join(root, 'a', skill));
      expect(actual).not.toContain('他人专用');
      expect(await prompt(scope, 'b')).not.toContain('验收职责 913');
    }
    const tree = await listAgentWorkspaceTree(
      { agent_id: 'a', view: 'skills' },
      { agentHomeRootDir: root },
    );
    expect(tree.tree.nodes.map((n) => n.path)).toEqual([skill]);
  });
  it('rejects a stale edit, supports an identical retry and preserves companion files on delete', async () => {
    await edit(skill, null, 'v1');
    const changes = await Promise.allSettled([edit(skill, 'v1', 'v2'), edit(skill, 'v1', 'v3')]);
    expect(changes.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
    expect(changes.find((v) => v.status === 'rejected')).toMatchObject({
      reason: { code: 'file_conflict' },
    });
    const current = await readFile(join(root, 'a', skill), 'utf8');
    await edit(skill, 'v1', current);
    const asset = join(root, 'a', 'skills/需求分析/data.txt');
    await writeFile(asset, 'keep');
    await edit(skill, current, null);
    await edit(skill, current, null);
    expect(await readFile(asset, 'utf8')).toBe('keep');
    expect(await prompt('agent')).not.toContain(join(root, 'a', skill));
  });
  it('rejects traversal, symlinks, invalid MCP and removal of the prompt', async () => {
    await symlink(join(root, 'b'), join(root, 'a', 'skills'), 'dir');
    for (const path of [skill, 'MEMORY.md', '../b/system_prompt.md', 'skills/../SKILL.md']) {
      await expect(edit(path, null, 'outside')).rejects.toMatchObject({ code: 'forbidden_path' });
    }
    await expect(edit('system_prompt.md', '', null)).rejects.toMatchObject({
      code: 'forbidden_path',
    });
    await expect(edit('mcp.json', null, '{oops')).rejects.toMatchObject({ code: 'forbidden_path' });
    const raw = '{"mcpServers":{"test":{"command":"example"}}}';
    await edit('mcp.json', null, raw);
    expect(await readFile(join(root, 'a/mcp.json'), 'utf8')).toBe(raw);
    expect(await prompt('conversation')).not.toContain(join(root, 'b'));
  });
  it('still starts when optional skills cannot be read', async () => {
    await edit('system_prompt.md', null, '职责仍有效');
    await edit(skill, null, 'skip');
    const dir = join(root, 'a/skills');
    await chmod(dir, 0);
    try {
      expect(await prompt('agent')).toContain('职责仍有效');
    } finally {
      await chmod(dir, 0o700);
    }
  });
});
