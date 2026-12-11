import type { AgentDto, UserDto } from "@silverhand/shared";

export interface MentionDirectory {
  agentsByName?: ReadonlyMap<string, AgentDto>;
  humansByName?: ReadonlyMap<string, UserDto>;
}

export const isGeneratedAgentHandle = (handle: string): boolean =>
  /^agent-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(handle);

/** Resolve display aliases only. Canonical references still require an exact handle. */
export function resolveMention(name: string, directory: MentionDirectory) {
  let agent = directory.agentsByName?.get(name);
  const human = directory.humansByName?.get(name);
  if (agent || human || !/^agent-[0-9a-f]{8}$/i.test(name)) return { agent, human };

  for (const candidate of directory.agentsByName?.values() ?? []) {
    if (!isGeneratedAgentHandle(candidate.name) || !candidate.name.startsWith(`${name}-`)) continue;
    if (agent && agent.id !== candidate.id) return { agent: undefined, human };
    agent = candidate;
  }
  return { agent, human };
}

/** Use the same visible name in live chips, exports, and plain-text previews. */
export function mentionDisplayLabel(
  agent: AgentDto | undefined,
  human: UserDto | undefined,
): string | null {
  return (
    agent?.display_name?.trim() || agent?.name || human?.display_name?.trim() || human?.name || null
  );
}
