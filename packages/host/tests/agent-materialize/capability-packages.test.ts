import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { materializeAgent } from '../../src/daemon/agent-materialize/index.js';
import {
  applyAgentCapabilities,
  getAgentCapabilities,
} from '../../src/daemon/agent-capabilities/index.js';

const agent = {
  agent_id: 'test-agent',
  agent_home_workspace_id: 'wsah_test-agent',
  name: 'test-agent',
  runtime: 'claude',
} as const;

describe('bundled Agent capability packages', () => {
  let sandbox: string;
  let resourcesDir: string;
  let agentHomeRootDir: string;
  let home: string;

  function write(path: string, content: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  function getDeps(platform: NodeJS.Platform = 'darwin') {
    return { agentHomeRootDir, resourcesDir, platform, arch: 'arm64' };
  }

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'ateam-capability-test-'));
    resourcesDir = join(sandbox, 'resources');
    agentHomeRootDir = join(sandbox, 'agents');
    home = join(agentHomeRootDir, agent.agent_id);
    write(
      join(resourcesDir, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        packages: {
          frontend: { skills: ['frontend', 'common'] },
          backend: { skills: ['backend', 'common'] },
          qa: { skills: ['qa', 'common'], mcp: ['promotion_e2e'] },
        },
      }),
    );
    for (const id of ['frontend', 'backend', 'qa', 'common'])
      write(join(resourcesDir, 'skills', id, 'SKILL.md'), `# ${id}\n`);
    write(join(resourcesDir, 'skills/qa/references/checklist.md'), '# Checklist\n');
    for (const file of [
      'start-mcp.sh',
      'e2e.config.mts',
      'npm-runtime-darwin-arm64.tgz',
      'npm-runtime-darwin-arm64.sha256',
    ])
      write(join(resourcesDir, 'promotion-e2e', file), 'fixture');
  });

  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  it('automatically seeds the selected role and preserves idempotent create retries', async () => {
    const deps = { agentHomeRootDir, capabilityResourcesDir: resourcesDir };
    const input = { ...agent, template_choice: 'frontend' } as const;
    const created = await materializeAgent(input, deps);
    expect(readFileSync(join(home, 'skills/frontend/SKILL.md'), 'utf8')).toBe('# frontend\n');
    expect(existsSync(join(home, 'skills/backend'))).toBe(false);
    writeFileSync(join(home, 'skills/frontend/SKILL.md'), '# My frontend skill\n');
    expect(await materializeAgent(input, deps)).toEqual(created);
    expect(readFileSync(join(home, 'skills/frontend/SKILL.md'), 'utf8')).toBe(
      '# My frontend skill\n',
    );
  });

  it('installs the community QA skills without an external runtime or MCP config', async () => {
    const manifestPath = join(resourcesDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.packages.qa.mcp;
    write(manifestPath, JSON.stringify(manifest));
    rmSync(join(resourcesDir, 'promotion-e2e'), { recursive: true, force: true });
    await materializeAgent(
      { ...agent, template_choice: 'qa' },
      { agentHomeRootDir, capabilityResourcesDir: resourcesDir },
    );
    expect(readFileSync(join(home, 'skills/qa/SKILL.md'), 'utf8')).toBe('# qa\n');
    expect(existsSync(join(home, 'mcp.json'))).toBe(false);
    const result = await getAgentCapabilities({ agent_id: agent.agent_id }, getDeps());
    expect(result.packages.find((pack) => pack.id === 'qa')).toMatchObject({
      mcp: [],
      mcp_state: 'none',
    });
  });

  it('seeds the QA skill references and only writes the launcher config when inputs are available', async () => {
    const deps = { agentHomeRootDir, capabilityResourcesDir: resourcesDir };
    await materializeAgent({ ...agent, template_choice: 'qa' }, deps);
    expect(readFileSync(join(home, 'skills/qa/references/checklist.md'), 'utf8')).toBe(
      '# Checklist\n',
    );
    const mcpPath = join(home, 'mcp.json');
    if (process.platform !== 'darwin' || process.arch !== 'arm64') {
      expect(existsSync(mcpPath)).toBe(false);
      return;
    }
    // The fake launcher and archive are never executed by creation.
    expect(JSON.parse(readFileSync(mcpPath, 'utf8'))).toEqual({
      mcpServers: {
        promotion_e2e: {
          type: 'stdio',
          command: '/bin/sh',
          args: [realpathSync(join(resourcesDir, 'promotion-e2e/start-mcp.sh'))],
        },
      },
    });
  });

  it('installs a selected package on an existing Agent and upgrades unchanged managed files', async () => {
    const deps = getDeps();
    const input = { agent_id: agent.agent_id, package_id: 'qa' } as const;
    const manual = { type: 'stdio', command: '/bin/echo', args: ['keep me'] };
    write(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { manual } }));
    write(join(home, 'skills/personal/SKILL.md'), '# Personal');
    const before = await getAgentCapabilities(input, deps);
    expect(before.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'available',
      mcp_state: 'available',
    });
    const applied = await applyAgentCapabilities(input, deps);
    expect(applied.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'installed',
      mcp_state: 'installed',
    });
    expect(JSON.parse(readFileSync(join(home, 'mcp.json'), 'utf8')).mcpServers).toMatchObject({
      manual,
      promotion_e2e: {
        command: '/bin/sh',
        args: [realpathSync(join(resourcesDir, 'promotion-e2e/start-mcp.sh'))],
      },
    });
    expect(readFileSync(join(home, 'skills/qa/references/checklist.md'), 'utf8')).toBe(
      '# Checklist\n',
    );
    expect(await applyAgentCapabilities(input, deps)).toEqual(applied);
    writeFileSync(join(resourcesDir, 'skills/qa/SKILL.md'), '# updated\n');
    const next = await getAgentCapabilities(input, deps);
    expect(next.packages.find((entry) => entry.id === 'qa')?.status).toBe('update_available');
    await applyAgentCapabilities(input, deps);
    expect(readFileSync(join(home, 'skills/qa/SKILL.md'), 'utf8')).toBe('# updated\n');
    expect(readFileSync(join(home, 'skills/personal/SKILL.md'), 'utf8')).toBe('# Personal');
  });

  it('installs QA skills alongside a valid custom promotion_e2e configuration', async () => {
    const input = { agent_id: agent.agent_id, package_id: 'qa' } as const;
    const mcpPath = join(home, 'mcp.json');
    const custom =
      JSON.stringify({ mcpServers: { promotion_e2e: { command: '/bin/echo' } } }, null, 2) + '\n';
    write(mcpPath, custom);
    const before = await getAgentCapabilities(input, getDeps());
    expect(before.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'available',
      mcp_state: 'installed',
      conflicts: [],
    });
    const installed = await applyAgentCapabilities(input, getDeps());
    expect(installed.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'installed',
      mcp_state: 'installed',
      conflicts: [],
    });
    expect(existsSync(join(home, 'skills/qa/SKILL.md'))).toBe(true);
    expect(readFileSync(mcpPath, 'utf8')).toBe(custom);
    expect(existsSync(join(home, '.ateam-promotion-e2e-sha256'))).toBe(false);
    expect(await applyAgentCapabilities(input, getDeps())).toEqual(installed);
    expect(
      (await getAgentCapabilities(input, getDeps('linux'))).packages.find(
        (entry) => entry.id === 'qa',
      ),
    ).toMatchObject({ status: 'installed', mcp_state: 'installed', conflicts: [] });
  });

  it('installs available skills when the MCP file needs repair', async () => {
    const input = { agent_id: agent.agent_id, package_id: 'qa' } as const;
    const deps = getDeps();
    const mcpPath = join(home, 'mcp.json');
    write(mcpPath, '{invalid MCP JSON');
    const before = await getAgentCapabilities(input, deps);
    expect(before.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'available',
      mcp_state: 'conflict',
      conflicts: ['mcp.json'],
    });
    const installed = await applyAgentCapabilities(input, deps);
    expect(installed.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'conflict',
      mcp_state: 'conflict',
      conflicts: ['mcp.json'],
    });
    expect(existsSync(join(home, 'skills/qa/SKILL.md'))).toBe(true);
    expect(readFileSync(mcpPath, 'utf8')).toBe('{invalid MCP JSON');
  });

  it('keeps a manually configured MCP under local ownership even when it matches the bundle', async () => {
    const input = { agent_id: agent.agent_id, package_id: 'qa' } as const;
    const mcpPath = join(home, 'mcp.json');
    const launcher = realpathSync(join(resourcesDir, 'promotion-e2e/start-mcp.sh'));
    const manual = JSON.stringify({
      mcpServers: { promotion_e2e: { type: 'stdio', command: '/bin/sh', args: [launcher] } },
    });
    write(mcpPath, manual);
    expect(
      (await getAgentCapabilities(input, getDeps())).packages.find((entry) => entry.id === 'qa'),
    ).toMatchObject({ status: 'available', mcp_state: 'installed', conflicts: [] });
    await applyAgentCapabilities(input, getDeps());
    expect(readFileSync(mcpPath, 'utf8')).toBe(manual);
    expect(existsSync(join(home, '.ateam-promotion-e2e-sha256'))).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
    'leaves unreadable entries alone and still adds other skills',
    async () => {
      const input = { agent_id: agent.agent_id, package_id: 'qa' } as const;
      const mcpPath = join(home, 'mcp.json');
      const localSkill = join(home, 'skills/common/SKILL.md');
      write(mcpPath, '{}');
      write(localSkill, '# Local copy\n');
      chmodSync(mcpPath, 0);
      chmodSync(localSkill, 0);
      const before = await getAgentCapabilities(input, getDeps());
      expect(before.packages.find((entry) => entry.id === 'qa')).toMatchObject({
        status: 'available',
        conflicts: ['skills/common', 'mcp.json'],
      });
      const after = await applyAgentCapabilities(input, getDeps());
      expect(after.packages.find((entry) => entry.id === 'qa')).toMatchObject({
        status: 'conflict',
        conflicts: ['skills/common', 'mcp.json'],
      });
      expect(existsSync(join(home, 'skills/qa/SKILL.md'))).toBe(true);
      chmodSync(mcpPath, 0o600);
      chmodSync(localSkill, 0o600);
      expect(readFileSync(mcpPath, 'utf8')).toBe('{}');
      expect(readFileSync(localSkill, 'utf8')).toBe('# Local copy\n');
    },
  );

  it('keeps QA skills usable when the packaged browser configuration is missing', async () => {
    mkdirSync(home, { recursive: true });
    rmSync(join(resourcesDir, 'promotion-e2e/e2e.config.mts'));
    const result = await applyAgentCapabilities(
      { agent_id: agent.agent_id, package_id: 'qa' },
      getDeps(),
    );
    expect(result.packages.find((entry) => entry.id === 'qa')).toMatchObject({
      status: 'installed',
      mcp_state: 'unavailable',
    });
    expect(existsSync(join(home, 'mcp.json'))).toBe(false);
  });

  it('adopts a byte-identical Skill without moving its content and then supports upgrades', async () => {
    const deps = getDeps();
    const target = join(home, 'skills/frontend/SKILL.md');
    write(target, '# frontend\n');
    write(join(home, 'skills/common/SKILL.md'), '# common\n');
    const input = { agent_id: agent.agent_id, package_id: 'frontend' } as const;
    const inode = statSync(target).ino;
    const initial = await getAgentCapabilities(input, deps);
    expect(initial.packages.find((entry) => entry.id === 'frontend')?.status).toBe(
      'update_available',
    );
    await applyAgentCapabilities(input, deps);
    expect(statSync(target).ino).toBe(inode);
    expect(existsSync(join(home, 'skills/frontend/.ateam-skill-sha256'))).toBe(true);
    write(join(resourcesDir, 'skills/frontend/SKILL.md'), '# New frontend\n');
    const upgraded = await applyAgentCapabilities(input, deps);
    expect(readFileSync(target, 'utf8')).toBe('# New frontend\n');
    expect(upgraded.packages.find((entry) => entry.id === 'frontend')?.status).toBe('installed');
  });

  it('offers installation when the only existing skill already matches a verified legacy install', async () => {
    const skillDir = join(home, 'skills/common');
    const content = '# common\n';
    const digest = createHash('sha256')
      .update('SKILL.md\0')
      .update(createHash('sha256').update(content).digest())
      .digest('hex');
    write(join(skillDir, 'SKILL.md'), content);
    write(join(skillDir, '.promotion-knowledge-sha256'), digest + '\n');
    const input = { agent_id: agent.agent_id, package_id: 'frontend' } as const;
    const before = await getAgentCapabilities(input, getDeps());
    expect(before.packages.find((entry) => entry.id === 'frontend')?.status).toBe('available');
    await applyAgentCapabilities(input, getDeps());
    expect(existsSync(join(skillDir, '.ateam-skill-sha256'))).toBe(false);
    expect(readFileSync(join(home, 'skills/frontend/SKILL.md'), 'utf8')).toBe('# frontend\n');
  });

  it('upgrades a verified legacy installation and keeps edited legacy files intact', async () => {
    const deps = getDeps();
    const files = [
      // Legacy pathlib sorts individual path components. The nested file
      // sorts before its dotted sibling even though a flat path sort differs.
      ['SKILL.md', '# Legacy frontend\n'],
      ['docs/reference.md', '# Legacy reference\n'],
      ['docs.md', '# Legacy docs\n'],
    ] as const;
    const legacy = createHash('sha256');
    for (const [path, content] of files) {
      legacy.update(path + '\0');
      legacy.update(createHash('sha256').update(content).digest());
    }
    const receipt = legacy.digest('hex') + '\n/old/knowledge/source\n';
    const userId = 'edited-agent';
    for (const folder of [home, join(agentHomeRootDir, userId)]) {
      for (const [path, content] of files) write(join(folder, 'skills/frontend', path), content);
      write(join(folder, 'skills/frontend/.promotion-knowledge-sha256'), receipt);
    }

    const input = { agent_id: agent.agent_id, package_id: 'frontend' } as const;
    const before = await getAgentCapabilities(input, deps);
    expect(before.packages.find((entry) => entry.id === 'frontend')?.status).toBe(
      'update_available',
    );
    const upgraded = await applyAgentCapabilities(input, deps);
    expect(upgraded.packages.find((entry) => entry.id === 'frontend')?.status).toBe('installed');
    expect(readFileSync(join(home, 'skills/frontend/SKILL.md'), 'utf8')).toBe('# frontend\n');

    const modified = join(agentHomeRootDir, userId, 'skills/frontend/docs/reference.md');
    write(modified, '# User edited legacy reference\n');
    const partial = await getAgentCapabilities({ ...input, agent_id: userId }, deps);
    expect(partial.packages.find((entry) => entry.id === 'frontend')).toMatchObject({
      status: 'available',
      conflicts: ['skills/frontend'],
    });
    const conflict = await applyAgentCapabilities({ ...input, agent_id: userId }, deps);
    expect(conflict.packages.find((entry) => entry.id === 'frontend')).toMatchObject({
      status: 'conflict',
      conflicts: ['skills/frontend'],
    });
    expect(readFileSync(modified, 'utf8')).toBe('# User edited legacy reference\n');
    expect(readFileSync(join(agentHomeRootDir, userId, 'skills/common/SKILL.md'), 'utf8')).toBe(
      '# common\n',
    );
  });

  it('rejects a redirected skills directory before making any writes', async () => {
    const outside = join(sandbox, 'unrelated');
    mkdirSync(home, { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, join(home, 'skills'), 'dir');
    await expect(
      applyAgentCapabilities({ agent_id: agent.agent_id, package_id: 'frontend' }, getDeps()),
    ).rejects.toMatchObject({ code: 'forbidden_path' });
    expect(existsSync(join(outside, 'frontend'))).toBe(false);
  });
});
