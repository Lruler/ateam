import { useQuery } from "@tanstack/react-query";
import {
  AgentAbilityCatalogSchema,
  apiPaths,
  runtimeCatalogEntry,
  type AgentDto,
} from "@ateam/shared";
import { api, ApiError } from "@/lib/api";
import { useAgentProfileMcp, useAgentWorkspaceTree } from "@/features/agents/hooks/hooks";
import { mcpNames, skillNames, type Ability } from "../model/composer-abilities";

// The server resolves both the runtime and the host from the owned Agent.
// Keep each project and runtime isolated, even during an in-place runtime switch.
export function useAbilityCatalog(
  agent: AgentDto | undefined,
  workspaceId: string | undefined,
  kinds: readonly Ability["kind"][],
) {
  const query = useQuery({
    queryKey: [
      "agents",
      agent?.id,
      "abilities",
      agent?.host_id,
      agent?.runtime,
      workspaceId ?? null,
    ],
    enabled: !!agent,
    retry: false,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      if (!agent) throw new Error("Missing ability target");
      const scope = workspaceId ? "?workspace_id=" + encodeURIComponent(workspaceId) : "";
      const response = await api<unknown>(apiPaths.agentAbilities(agent.id) + scope);
      const data = AgentAbilityCatalogSchema.parse(response);
      if (data.runtime !== agent.runtime) throw new Error("Agent runtime changed");
      return data;
    },
  });

  // Older servers lack the route and older hosts refuse the discovery intent.
  // Their existing profile-only picker remains usable. No fallback on permission errors.
  const legacy = query.error instanceof ApiError && [404, 502].includes(query.error.status);
  const skills = legacy && kinds.includes("skill");
  const servers =
    legacy &&
    kinds.includes("mcp") &&
    agent &&
    runtimeCatalogEntry(agent.runtime).supportsProfileMcp;
  const tree = useAgentWorkspaceTree(skills && agent ? agent.id : null, { kind: "home" }, "skills");
  const profile = useAgentProfileMcp(servers && agent ? agent.id : null);
  if (!legacy || !agent)
    return {
      items: query.data?.items ?? [],
      loading: query.isPending,
      fetching: query.isFetching,
      error: query.isError,
      incomplete: query.data?.incomplete,
      legacy: false,
      refresh: () => void query.refetch(),
    };
  const names = servers ? mcpNames(profile.data ?? null, agent.runtime) : [];
  const items: Ability[] = [
    ...(skills ? skillNames(tree.data?.nodes ?? []) : []).map(
      (name) => ({ kind: "skill", source: "profile", name }) as const,
    ),
    ...(names ?? []).map((name) => ({ kind: "mcp", source: "profile", name }) as const),
  ];
  return {
    items,
    legacy,
    loading: (skills && tree.isPending) || (servers && profile.isPending),
    fetching: query.isFetching || (skills && tree.isFetching) || (servers && profile.isFetching),
    error: (skills && tree.isError) || (servers && profile.isError) || names === null,
    incomplete: false,
    refresh: () => {
      void query.refetch();
      if (skills) void tree.refetch();
      if (servers) void profile.refetch();
    },
  };
}
