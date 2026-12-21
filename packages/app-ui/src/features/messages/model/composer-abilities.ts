import {
  agentSkillNameFromPath,
  CURRENT_CHROME_MCP_SERVER,
  isCurrentChromeMcpServer,
  formatReferenceToken,
  parseMcpConfig,
  projectProfileMcpForRuntime,
  runtimeCatalogEntry,
  runtimeMcpServerName,
  type AgentAbility,
  type AgentDto,
  type AgentWorkspaceTreeNode,
  type RuntimeKind,
} from "@ateam/shared";
import { extractMessageReferences } from "@ateam/shared/reference-markdown";
import { t, locale } from "@/lib/i18n";

export type Ability = Readonly<AgentAbility>;
export type AbilityDraft = Readonly<{
  agentId: string;
  hostId?: string | null;
  runtime: RuntimeKind;
  items: readonly Ability[];
}>;

export function capabilityAgents<
  T extends Pick<AgentDto, "id" | "created_by_user_id" | "materialization_status">,
>(agents: readonly T[], viewer: string | null, recipients: ReadonlySet<string>): T[] {
  return viewer
    ? agents.filter(
        (a) =>
          a.created_by_user_id === viewer &&
          a.materialization_status === "active" &&
          recipients.has(a.id),
      )
    : [];
}
export function skillNames(nodes: readonly Pick<AgentWorkspaceTreeNode, "kind" | "path">[]) {
  return nodes
    .flatMap((node) => {
      const name = node.kind === "file" && agentSkillNameFromPath(node.path);
      return name ? [name] : [];
    })
    .sort();
}
// Only name references cross into the draft. Never copy config, transport,
// environment, or an error message returned by a profile endpoint.
export function mcpNames(raw: string | null, runtime: RuntimeKind): string[] | null {
  if (!runtimeCatalogEntry(runtime).supportsProfileMcp) return null;
  const parsed = parseMcpConfig(raw ?? "");
  if (!parsed.ok) return null;
  try {
    projectProfileMcpForRuntime(parsed.config, runtime);
  } catch {
    return null;
  }
  const servers = parsed.config.mcpServers;
  return Object.keys(servers)
    .filter(
      (name) => name !== CURRENT_CHROME_MCP_SERVER || !isCurrentChromeMcpServer(servers[name]),
    )
    .sort();
}
export const abilityKey = (item: Ability) => [item.kind, item.source, item.name].join("/");

export function containsSelection(
  items: readonly Ability[],
  draft: AbilityDraft,
  runtime: RuntimeKind,
  hostId?: string | null,
) {
  const available = new Set(items.map(abilityKey));
  return (
    draft.hostId === hostId &&
    draft.runtime === runtime &&
    draft.items.every((i) => available.has(abilityKey(i)))
  );
}

// Recent items only influence ranking. They cannot resurrect removed tools or leak between members.
const recent = new Map<string, string[]>();
export const clearRecentAbilities = () => recent.clear();
const recentKey = (agentId: string, runtime: RuntimeKind, userId: string) =>
  JSON.stringify([userId, agentId, runtime]);
export function rememberAbilities(selection: AbilityDraft, userId: string) {
  const key = recentKey(selection.agentId, selection.runtime, userId);
  recent.set(
    key,
    [...new Set([...selection.items.map(abilityKey), ...(recent.get(key) ?? [])])].slice(0, 5),
  );
}
export function recentAbilities(agent: Pick<AgentDto, "id" | "runtime" | "created_by_user_id">) {
  return recent.get(recentKey(agent.id, agent.runtime, agent.created_by_user_id)) ?? [];
}
export function filterAbilities(
  items: readonly Ability[],
  kind: Ability["kind"] | "all",
  query: string,
  history: readonly string[],
  sourceLabel: (item: Ability) => string,
) {
  const term = query.trim().toLowerCase();
  const rank = (item: Ability) => {
    const name = item.name.toLowerCase();
    if (term) return name === term ? 0 : name.startsWith(term) ? 1 : 2;
    const index = history.indexOf(abilityKey(item));
    return index < 0 ? history.length : index;
  };
  return items
    .filter(
      (item) =>
        (kind === "all" || item.kind === kind) &&
        (!term ||
          [item.name, item.kind, sourceLabel(item)].some((s) => s.toLowerCase().includes(term))),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) || a.name.localeCompare(b.name) || a.source.localeCompare(b.source),
    );
}

export function toggleAbility(
  previous: AbilityDraft | undefined,
  agent: Pick<AgentDto, "id" | "runtime"> & { host_id?: string | null },
  choice: Ability,
): AbilityDraft | undefined {
  const items =
    previous?.agentId === agent.id &&
    previous.hostId === agent.host_id &&
    previous.runtime === agent.runtime
      ? previous.items
      : [];
  const keep = items.filter((item) => abilityKey(item) !== abilityKey(choice));
  const next = keep.length === items.length ? [...items, choice] : keep;
  return next.length
    ? { agentId: agent.id, hostId: agent.host_id, runtime: agent.runtime, items: next }
    : undefined;
}

export function encodeAbilities(
  content: string,
  selection: AbilityDraft | undefined,
  agent: (Pick<AgentDto, "id" | "name" | "runtime"> & { host_id?: string | null }) | undefined,
  route: "group" | "direct" | "lead",
) {
  if (!selection) return content;
  if (
    !agent ||
    selection.agentId !== agent.id ||
    selection.hostId !== agent.host_id ||
    selection.runtime !== agent.runtime
  )
    throw new Error("Capability recipient changed");
  const names = selection.items.map((item) => {
    if (item.kind === "mcp") {
      const server =
        item.source === "profile" ? runtimeMcpServerName("profile", item.name) : item.name;
      return "MCP `" + server + "`";
    }
    if (item.source === "shared" && agent.runtime === "claude")
      return "Skill `~/.agents/skills/" + item.name + "/SKILL.md`";
    return (item.source === "profile" ? "Ateam Skill `" : "Skill `") + item.name + "`";
  });
  const refs = route === "lead" ? [] : extractMessageReferences(content);
  // Without an explicit address, mentioning only someone else in a DM
  // classifies the owner of these tools as a bystander.
  const address =
    (route === "group" || refs.length > 0) &&
    !refs.some((r) => r.kind === "agent" && r.handle === agent.name)
      ? formatReferenceToken({ kind: "agent", handle: agent.name }) + " "
      : "";
  return (
    address +
    t("messages.abilityUse", { tools: names.join(locale === "zh" ? "、" : ", ") }) +
    (content ? "\n\n" + content : "")
  );
}
