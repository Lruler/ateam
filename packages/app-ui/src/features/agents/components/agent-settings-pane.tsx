import { useEffect, useState } from "react";
import { agentSkillNameFromPath, isAgentSkillName, type AgentDto } from "@ateam/shared";
import { getCurrentUserId } from "@/features/session/current-user";
import { Button } from "@/components/ui/button";
import { EditIcon } from "@/icons";
import { cn } from "@/lib/cn";
import { ApiError } from "@/lib/api";
import { parseApiErrorBody } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";
import { getPlatform } from "@/platform";
import { FeishuChannelConnection } from "@/features/conversation-shell/components/feishu-channel-connection";
import { useAgentAvatarObjectUrls } from "../hooks/avatar-hooks";
import { canEditAgentProfile } from "../model/permissions";
import { isBackendUnreachable, isUpdateRequired, useViewerUser } from "@/features/session/hooks";
import { useAgentWorkspaceFile, useAgentWorkspaceTree } from "../hooks/hooks";
import { AgentMcpPane } from "./agent-mcp-pane";
import { ProfileFileEditor } from "./profile-file-editor";
import { AgentWorkspaceContainer, AgentWorkspacePane } from "./agent-workspace-pane";
import { RuntimeConfigEditor } from "./runtime-config-editor";
import { sideAgentWorkspaceSource } from "../model/workspace-source";

type Section = "runtime" | "prompt" | "skills" | "mcp" | "files" | "feishu";

export function AgentSettingsPane({
  agent,
  mode,
  workspaceId,
  initialSection,
}: {
  agent: AgentDto;
  mode: "full" | "side";
  workspaceId: string | null;
  initialSection: "runtime" | "mcp" | "files";
}): JSX.Element {
  const preference =
    "ateam:layout.agent-settings:" + getCurrentUserId() + ":" + agent.id + ":" + mode;
  const [active, setActive] = useState<Section>(() => {
    try {
      const last = localStorage.getItem(preference);
      if (
        last === "runtime" ||
        last === "mcp" ||
        last === "skills" ||
        last === "files" ||
        last === "prompt"
      )
        return last;
    } catch {
      /* private storage */
    }
    return initialSection;
  });
  const [opened, setOpened] = useState<ReadonlySet<Section>>(() => new Set([active]));
  const viewer = useViewerUser().data;
  const feishu = getPlatform().feishuOnboarding;
  const canUseFeishu = Boolean(
    feishu &&
    viewer &&
    !isBackendUnreachable(viewer) &&
    !isUpdateRequired(viewer) &&
    canEditAgentProfile(viewer, agent),
  );
  const selectSection = (next: Section) => {
    try {
      if (next !== "feishu") localStorage.setItem(preference, next);
    } catch {
      /* optional */
    }
    setActive(next);
    setOpened((current) => (current.has(next) ? current : new Set([...current, next])));
  };
  const labels: Record<Section, string> = {
    runtime: t("agents.runtime"),
    prompt: t("agents.systemPrompt"),
    skills: "Skill",
    mcp: "MCP",
    files: t("agents.memoryAndFiles"),
    feishu: t("agents.feishu"),
  };
  const sections = (Object.keys(labels) as Section[]).filter(
    (id) => id !== "feishu" || canUseFeishu,
  );

  return (
    <section className="agent-settings-content">
      <nav aria-label={t("ui.settings")} className="agent-settings-nav">
        {sections.map((id) => (
          <button
            key={id}
            type="button"
            className={cn(
              "agent-settings-tab focus-outline",
              active === id && "agent-settings-tab-selected",
            )}
            aria-current={active === id ? "page" : undefined}
            onClick={() => selectSection(id)}
          >
            {labels[id]}
          </button>
        ))}
      </nav>
      {(opened.has("runtime") || active === "runtime") && (
        <div hidden={active !== "runtime"}>
          <RuntimeSettings agent={agent} />
        </div>
      )}
      {(opened.has("prompt") || active === "prompt") && (
        <div hidden={active !== "prompt"}>
          <StoredFile agentId={agent.id} path="system_prompt.md" />
        </div>
      )}
      {opened.has("skills") && (
        <div hidden={active !== "skills"}>
          <SkillsPane agentId={agent.id} />
        </div>
      )}
      {opened.has("mcp") && (
        <div hidden={active !== "mcp"}>
          <AgentMcpPane agentId={agent.id} runtime={agent.runtime} />
        </div>
      )}
      {opened.has("files") && (
        <div hidden={active !== "files"}>
          <AgentSettingsFiles agent={agent} mode={mode} workspaceId={workspaceId} />
        </div>
      )}
      {opened.has("feishu") && feishu && (
        <div hidden={active !== "feishu"}>
          <FeishuPane agent={agent} capability={feishu} />
        </div>
      )}
      {(active === "prompt" || active === "skills") && (
        <p className="text-xs text-text-muted">{t("agents.nextStart")}</p>
      )}
    </section>
  );
}

function FeishuPane({
  agent,
  capability,
}: {
  agent: AgentDto;
  capability: NonNullable<ReturnType<typeof getPlatform>["feishuOnboarding"]>;
}) {
  const avatarUrls = useAgentAvatarObjectUrls([agent]);
  if (agent.session_scope !== "agent")
    return <p className="text-sm text-text-muted">{t("agents.feishuChannelOnly")}</p>;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-sm font-semibold">{t("agents.feishu")}</h2>
      <p className="text-sm text-text-secondary">{t("agents.feishuHint")}</p>
      <FeishuChannelConnection
        capability={capability}
        workspaceId={null}
        channelId={null}
        agents={[agent]}
        avatarUrls={avatarUrls}
      />
    </section>
  );
}
function RuntimeSettings({ agent }: { agent: AgentDto }) {
  const [editing, setEditing] = useState(false);
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{t("agents.runtimeConfiguration")}</h2>
        {!editing && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("agents.editRuntimeConfiguration")}
            title={t("agents.editRuntimeConfiguration")}
            onClick={() => setEditing(true)}
          >
            <EditIcon aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>
      <RuntimeConfigEditor
        agent={agent}
        canEdit
        editing={editing}
        onExitEdit={() => setEditing(false)}
      />
    </section>
  );
}

function AgentSettingsFiles({
  agent,
  mode,
  workspaceId,
}: {
  agent: AgentDto;
  mode: "full" | "side";
  workspaceId: string | null;
}) {
  const source = sideAgentWorkspaceSource(agent.session_scope, workspaceId);
  const key = source.kind === "home" ? "home" : source.workspaceId;
  return (
    <div className="agent-settings-files">
      {mode === "full" ? (
        <AgentWorkspacePane agentId={agent.id} />
      ) : (
        <AgentWorkspaceContainer key={key} agentId={agent.id} source={source} layout="compact" />
      )}
    </div>
  );
}

function StoredFile({
  agentId,
  path,
  onRemoved,
}: {
  agentId: string;
  path: string;
  onRemoved?: () => void;
}) {
  const file = useAgentWorkspaceFile(agentId, { kind: "home" }, path);
  const skill = agentSkillNameFromPath(path);
  const missing =
    file.error instanceof ApiError && parseApiErrorBody(file.error.body).code === "not_found";
  if (file.isLoading) return <p role="status">{t("common.loading")}</p>;
  if (file.isError && !(missing && !skill))
    return (
      <p role="alert">
        {file.error.message}{" "}
        <Button size="sm" variant="ghost" onClick={() => void file.refetch()}>
          {t("common.retry")}
        </Button>
      </p>
    );
  if (file.data?.truncated) return <p role="alert">{t("agents.fileLimit")}</p>;
  if (file.data?.preview) return <p role="alert">{t("agents.filePreviewUnavailable")}</p>;
  return (
    <ProfileFileEditor
      agentId={agentId}
      path={path}
      raw={file.data?.content ?? null}
      label={skill ?? t("agents.systemPrompt")}
      removableName={skill ?? undefined}
      reload={() => file.refetch({ throwOnError: true })}
      onSaved={(removed) => {
        if (removed) onRemoved?.();
      }}
    />
  );
}

function SkillsPane({ agentId }: { agentId: string }) {
  const tree = useAgentWorkspaceTree(agentId, { kind: "home" }, "skills");
  // null selects the first existing Skill, empty string opens the creation form.
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [openedSkills, setOpenedSkills] = useState<ReadonlySet<string>>(() => new Set());
  const names = (tree.data?.nodes ?? [])
    .flatMap((node) => {
      const n = node.kind === "file" && agentSkillNameFromPath(node.path);
      return n ? [n] : [];
    })
    .sort();
  const active = selected === "" ? "" : selected && names.includes(selected) ? selected : names[0];
  useEffect(() => {
    if (active) {
      setOpenedSkills((current) => (current.has(active) ? current : new Set([...current, active])));
    }
  }, [active]);
  if (tree.isLoading) return <p role="status">{t("common.loading")}</p>;
  if (tree.isError && !tree.data)
    return (
      <p role="alert">
        {tree.error instanceof ApiError &&
        parseApiErrorBody(tree.error.body).code === "host_update_required"
          ? t("agents.profileHostUpdate")
          : tree.error.message}{" "}
        <Button size="sm" variant="ghost" onClick={() => void tree.refetch()}>
          {t("common.retry")}
        </Button>
      </p>
    );
  const valid = isAgentSkillName(name);
  const duplicate = names.includes(name);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {names.map((n) => (
          <Button
            key={n}
            size="sm"
            variant={n === active ? "soft" : "ghost"}
            aria-pressed={n === active}
            onClick={() => setSelected(n)}
          >
            {n}
          </Button>
        ))}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setCreating(true);
            setSelected("");
          }}
        >
          {t("agents.addSkill")}
        </Button>
      </div>
      {creating && (
        <div hidden={active !== ""} className={cn(active === "" && "flex flex-col gap-3")}>
          <label className="flex flex-col gap-1 text-sm font-medium">
            {t("agents.skillName")}
            <input
              value={name}
              autoFocus
              maxLength={64}
              aria-invalid={!!name && (!valid || duplicate)}
              className="rounded-(--control-radius) border border-border-subtle bg-bg-base px-3 py-2 focus-outline"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {duplicate ? (
            <p role="alert" className="text-xs text-error">
              {t("agents.skillExists")}
            </p>
          ) : (
            !valid && <p className="text-xs text-text-muted">{t("agents.skillNameHint")}</p>
          )}
          <ProfileFileEditor
            agentId={agentId}
            path={`skills/${name}/SKILL.md`}
            raw={null}
            label={t("agents.skillContent")}
            disabled={!valid || duplicate}
            onSaved={() => {
              setSelected(name);
              setCreating(false);
              setName("");
            }}
          />
        </div>
      )}
      {names
        .filter((skill) => skill === active || openedSkills.has(skill))
        .map((skill) => (
          <div key={skill} hidden={skill !== active}>
            <StoredFile
              agentId={agentId}
              path={`skills/${skill}/SKILL.md`}
              onRemoved={() => {
                if (skill === active) setSelected(null);
              }}
            />
          </div>
        ))}
      {active === undefined && <p className="text-sm text-text-muted">{t("agents.noSkills")}</p>}
    </div>
  );
}
