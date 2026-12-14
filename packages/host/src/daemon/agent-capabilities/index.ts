import { join } from 'node:path';
import { parseMcpConfig, PROFILE_FILE_EDIT_LIMIT } from '@ateam/shared';
import type {
  AgentCapabilitiesApplyParams,
  AgentCapabilitiesGetParams,
  AgentCapabilitiesResult,
} from '../../protocol.js';
import { withProfileFileWrite } from '../profile-file-write-lock.js';
import { type ProfileChange, type ProfileState, useProfileTool } from './profile-tool.js';
import {
  AgentCapabilitiesError,
  type BundledCapabilityOptions,
  type BundledCapabilityPackage,
  loadBundledCapabilities,
  MANAGED_MCP_NAME,
  sha256,
} from './resources.js';

interface CapabilityManagerDeps extends BundledCapabilityOptions {
  agentHomeRootDir: string;
}

interface Plan {
  summary: AgentCapabilitiesResult['packages'][number];
  change: ProfileChange;
}

function planPackage(pack: BundledCapabilityPackage, profile: ProfileState): Plan {
  const change: ProfileChange = { skills: [] };
  const conflicts: string[] = [];
  let update = false;
  for (const skill of pack.skills) {
    const previous = profile.skills[skill.name] ?? { kind: 'conflict' as const };
    if (previous.kind === 'skill' && previous.digest === skill.digest) {
      if (previous.receipt !== skill.digest && !previous.verifiedLegacy) {
        update = true;
        change.skills.push({ ...skill, previous, operation: 'adopt' });
      }
      continue;
    }
    if (
      previous.kind === 'missing' ||
      (previous.kind === 'skill' &&
        (previous.digest === previous.receipt || previous.verifiedLegacy))
    ) {
      update ||= previous.kind === 'skill';
      change.skills.push({ ...skill, previous, operation: 'install' });
    } else {
      conflicts.push(`skills/${skill.name}`);
    }
  }

  let mcpState: Plan['summary']['mcp_state'] = pack.mcp.length ? 'unavailable' : 'none';
  if (pack.mcp.length) {
    const currentText = profile.mcp.kind === 'file' ? profile.mcp.text : '';
    const parsed = parseMcpConfig(currentText);
    if (!parsed.ok || profile.mcp.kind === 'conflict') {
      mcpState = 'conflict';
      conflicts.push('mcp.json');
    } else {
      const current = parsed.config.mcpServers[MANAGED_MCP_NAME];
      mcpState = current ? 'installed' : 'unavailable';
      if (pack.mcpConfig) {
        const digest = sha256(JSON.stringify(pack.mcpConfig));
        const oldDigest = current ? sha256(JSON.stringify(current)) : undefined;
        const receipt =
          profile.mcpReceipt.kind === 'file' ? profile.mcpReceipt.text.trim() : undefined;
        // An existing custom server works as the package's MCP without transferring ownership to Ateam.
        if (!current || (receipt === oldDigest && oldDigest !== digest)) {
          const content =
            JSON.stringify(
              {
                mcpServers: { ...parsed.config.mcpServers, [MANAGED_MCP_NAME]: pack.mcpConfig },
              },
              null,
              2,
            ) + '\n';
          if (
            profile.mcpReceipt.kind !== 'conflict' &&
            Buffer.byteLength(content) <= PROFILE_FILE_EDIT_LIMIT
          ) {
            mcpState = current ? 'update_available' : 'available';
            update ||= Boolean(current);
            change.mcp = { previous: profile.mcp, content, digest };
          } else {
            mcpState = 'conflict';
            conflicts.push('mcp.json');
          }
        }
      }
    }
  }

  const status = update
    ? 'update_available'
    : change.skills.length || change.mcp
      ? 'available'
      : conflicts.length
        ? 'conflict'
        : 'installed';
  return {
    summary: {
      id: pack.id,
      skills: pack.skills.map((skill) => skill.name),
      mcp: pack.mcp,
      status,
      mcp_state: mcpState,
      conflicts,
    },
    change,
  };
}

function checkAgentId(agentId: string): void {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(agentId))
    throw new AgentCapabilitiesError('forbidden_path', 'Invalid Agent profile identifier');
}

function skillNames(packages: BundledCapabilityPackage[]): string[] {
  return [...new Set(packages.flatMap((pack) => pack.skills.map((skill) => skill.name)))];
}

export async function getAgentCapabilities(
  params: AgentCapabilitiesGetParams,
  deps: CapabilityManagerDeps,
): Promise<AgentCapabilitiesResult> {
  checkAgentId(params.agent_id);
  const packages = loadBundledCapabilities(deps);
  const profile = await useProfileTool(
    deps.agentHomeRootDir,
    params.agent_id,
    skillNames(packages),
  );
  return { ok: true, packages: packages.map((pack) => planPackage(pack, profile).summary) };
}

export async function applyAgentCapabilities(
  params: AgentCapabilitiesApplyParams,
  deps: CapabilityManagerDeps,
): Promise<AgentCapabilitiesResult> {
  checkAgentId(params.agent_id);
  return withProfileFileWrite(join(deps.agentHomeRootDir, params.agent_id), async () => {
    const packages = loadBundledCapabilities(deps);
    const names = skillNames(packages);
    let profile = await useProfileTool(deps.agentHomeRootDir, params.agent_id, names);
    const selected = packages.find((pack) => pack.id === params.package_id);
    if (!selected)
      throw new AgentCapabilitiesError('resources_unavailable', 'Unknown Ateam capability bundle');
    const { change } = planPackage(selected, profile);
    if (change.skills.length || change.mcp)
      profile = await useProfileTool(deps.agentHomeRootDir, params.agent_id, names, change);
    return { ok: true, packages: packages.map((pack) => planPackage(pack, profile).summary) };
  });
}
