import {
  AgentGetResponseSchema,
  AgentAbilityCatalogSchema,
  AgentAbilitySchema,
  isAgentSkillName,
  TEMPORARY_CHAT_LIMITS,
  AgentWorkspaceFileReadSchema,
  RuntimeModelsResponseSchema,
  apiPaths,
  temporaryModelId,
} from "@ateam/shared";
import {
  askTemporaryClaude,
  readTemporarySkills,
  openTemporaryTools,
  TemporaryRequestError,
  type TemporaryToolContext,
} from "@ateam/host";
import type { ClientPlatform } from "@ateam/client";

type Ask = NonNullable<ClientPlatform["temporaryChat"]>;
interface Context {
  viewer: string;
  host: string;
  valid: () => boolean;
  read: (path: string) => Promise<unknown>;
  ask?: typeof askTemporaryClaude;
  execution?: TemporaryToolContext;
}

// A local owner may ask without first creating a DM. The renderer supplies
// neither a role file path nor a model override. Read through the normal
// privileged API so agent-home boundary and symlink checks still apply.
async function selectedAbilities(input: Parameters<Ask>[0], read: Context["read"]) {
  if (!Array.isArray(input.skills) || input.skills.length > TEMPORARY_CHAT_LIMITS.skills)
    throw new Error();
  const choices = input.skills.map((item) => AgentAbilitySchema.parse(item));
  const catalog = AgentAbilityCatalogSchema.parse(
    await read(apiPaths.agentAbilities(input.agentId)),
  );
  const seen = new Set<string>();
  for (const choice of choices) {
    const key = choice.kind + "/" + choice.source + "/" + choice.name;
    if (
      seen.has(key) ||
      catalog.runtime !== input.runtime ||
      choice.source === "project" ||
      !catalog.items.some(
        (item) =>
          item.kind === choice.kind && item.source === choice.source && item.name === choice.name,
      )
    )
      throw new Error();
    seen.add(key);
  }
  const native = await readTemporarySkills(
    input.runtime,
    choices.filter((item) => item.kind === "skill" && item.source !== "profile"),
  );
  const resolved = [];
  let length = 0;
  for (const choice of choices) {
    if (choice.kind !== "skill") continue;
    let text: string | undefined;
    if (choice.source === "profile") {
      if (!isAgentSkillName(choice.name)) throw new Error();
      const path = "skills/" + choice.name + "/SKILL.md";
      const result = (await read(
        apiPaths.agentWorkspaceFile(input.agentId) + "?path=" + encodeURIComponent(path),
      )) as { file: unknown };
      const entry = AgentWorkspaceFileReadSchema.parse(result.file);
      if (entry.truncated || entry.preview || entry.path !== path) throw new Error();
      text = entry.content;
    } else text = native.shift();
    if (!text?.trim() || (length += text.length) > TEMPORARY_CHAT_LIMITS.skillCharacters)
      throw new Error();
    resolved.push({ name: choice.name, text });
  }
  return { choices, skills: resolved };
}

export async function answerTemporaryChat(
  input: Parameters<Ask>[0],
  { viewer, host, valid, read, execution, ask = askTemporaryClaude }: Context,
): ReturnType<Ask> {
  const unavailable = { error: "unavailable" } as const;
  if (
    !valid() ||
    !input ||
    typeof input.agentId !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(input.agentId) ||
    !Array.isArray(input.messages)
  )
    return unavailable;
  let tools: Awaited<ReturnType<typeof openTemporaryTools>> | undefined;
  let stage: "unavailable" | "role" | "request" | "skill" | "tool" = "unavailable";
  try {
    const id = encodeURIComponent(input.agentId);
    const result = AgentGetResponseSchema.parse(await read(apiPaths.agent(id)));
    if (!valid() || result.view !== "privileged") return unavailable;
    const agent = result.agent;
    if (
      agent.id !== input.agentId ||
      agent.created_by_user_id !== viewer ||
      agent.host_id !== host ||
      agent.materialization_status !== "active" ||
      agent.deletion_started_at != null ||
      agent.runtime !== input.runtime ||
      !agent.model
    )
      return unavailable;

    const catalog = RuntimeModelsResponseSchema.parse(
      await read(apiPaths.hostRuntimeModels(host, "claude")),
    );
    const model = temporaryModelId(agent.model, catalog.models);
    if (!valid() || catalog.runtime !== "claude" || !model || model !== input.model)
      return unavailable;

    stage = "role";
    const file = (await read(apiPaths.agentWorkspaceFile(id) + "?path=system_prompt.md")) as {
      file: unknown;
    };
    const role = AgentWorkspaceFileReadSchema.parse(file.file);
    if (role.truncated || role.preview || role.path !== "system_prompt.md")
      return { error: "role" };
    if (!valid()) return unavailable;

    stage = "skill";
    const { choices, skills } =
      input.skills === undefined
        ? { choices: [], skills: [] }
        : await selectedAbilities(input, read);
    if (!valid()) return unavailable;
    if (choices.length && execution) {
      stage = "tool";
      tools = await openTemporaryTools(input.runtime, input.agentId, host, choices, execution);
    } else if (choices.some((item) => item.kind === "mcp")) return { error: "tool" };
    if (!valid()) return unavailable;
    stage = "request";
    const text = await ask(
      model,
      {
        name: agent.display_name.trim() || agent.name,
        description: agent.description,
        role: role.content,
        ...(skills?.length && { skills }),
      },
      input.messages,
      { isCurrent: valid, tools, signal: execution?.signal },
    );
    return valid() ? { text } : unavailable;
  } catch (error) {
    if (!valid()) return unavailable;
    return { error: error instanceof TemporaryRequestError ? error.reason : stage };
  } finally {
    await tools?.close();
  }
}
