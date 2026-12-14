import { useId, useState } from "react";
import { runtimeCliLabel, type AgentDto } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { iconMarkup, useNativeBar } from "@/components/layout/native-page-bar";
import { paneChrome } from "@/components/layout/pane-chrome";
import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import { Button } from "@/components/ui/button";
import { CreateAgentDialog } from "@/features/agents/components/create-agent-dialog";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useAgents, useAgentPresence } from "@/features/agents/hooks/hooks";
import { PRESENCE_TONE_DOT, projectPresence } from "@/features/agents/model/presence-projection";
import { ChevronRightIcon, PlusIcon } from "@/icons";
import { t } from "@/lib/i18n";
import "./agent-directory.css";

export function AgentDirectory({ onSelectAgent }: { onSelectAgent: (id: string) => void }) {
  const [createOpen, setCreateOpen] = useState(false);
  const directory = useAgents();
  const agents = directory.data ?? [];
  const avatars = useAgentAvatarObjectUrls(agents);
  const title = t("agentPage.agents");
  const newAgentLabel = t("agentPage.newAgent2");
  const native = useNativeBar(
    {
      title,
      titleAction: null,
      actions: [[{ id: "new-agent", label: newAgentLabel, icon: iconMarkup(PlusIcon) }]],
      tabs: null,
      addTabs: null,
    },
    {
      action: ({ id }) => {
        if (id === "new-agent") setCreateOpen(true);
      },
    },
  );

  return (
    <main data-panel="detail" className="agent-directory" style={paneChrome}>
      {native.clearance}
      <div className="agent-directory-content agent-activity-column">
        <header className="agent-directory-header">
          <h1 className={native.active ? "sr-only" : undefined}>{title}</h1>
          {!native.active ? (
            <Button size="sm" variant="neutral" onClick={() => setCreateOpen(true)}>
              <PlusIcon aria-hidden className="size-4" />
              {newAgentLabel}
            </Button>
          ) : null}
        </header>
        {directory.isLoading ? (
          <SidebarRowsSkeleton label={t("agentPage.loadingAgents")} members />
        ) : directory.isError && agents.length === 0 ? (
          <div role="alert" className="agent-directory-empty">
            <p>{t("agents.couldNotLoadAgent")}</p>
            <Button size="sm" variant="neutral" onClick={() => void directory.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : agents.length === 0 ? (
          <p className="agent-directory-empty">{t("agentPage.noAgents")}</p>
        ) : (
          <ul className="agent-directory-list" aria-label={title}>
            {agents.map((agent) => (
              <li key={agent.id}>
                <AgentDirectoryRow
                  agent={agent}
                  avatarUrl={avatars.get(agent.id) ?? null}
                  onSelect={() => onSelectAgent(agent.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <CreateAgentDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={onSelectAgent} />
    </main>
  );
}

function AgentDirectoryRow({
  agent,
  avatarUrl,
  onSelect,
}: {
  agent: AgentDto;
  avatarUrl: string | null;
  onSelect: () => void;
}) {
  const id = useId();
  const presence = useAgentPresence(agent.id);
  const status = presence ? projectPresence({ scope: "global", presence }) : null;
  const label = agent.display_name.trim() || agent.name;
  return (
    <button
      type="button"
      className="agent-directory-row focus-outline"
      aria-labelledby={id}
      aria-describedby={`${id}-description ${id}-runtime${status ? ` ${id}-status` : ""}`}
      onClick={onSelect}
    >
      <AgentAvatar runtime={agent.runtime} size={AVATAR_PX.md} avatarObjectUrl={avatarUrl} alt="" />
      <span className="agent-directory-identity">
        <strong id={id} dir="auto">
          {label}
        </strong>
        <span id={`${id}-description`} dir="auto">
          {agent.description?.trim() || `@${agent.name}`}
        </span>
      </span>
      <span className="agent-directory-runtime" id={`${id}-runtime`}>
        {runtimeCliLabel(agent.runtime)}
      </span>
      {status ? (
        <span
          className="agent-directory-status"
          id={`${id}-status`}
          aria-label={status.a11yLabel}
          title={status.detail}
        >
          <i aria-hidden className={PRESENCE_TONE_DOT[status.tone]} />
          {status.label}
        </span>
      ) : null}
      <ChevronRightIcon className="agent-directory-chevron" aria-hidden />
    </button>
  );
}
