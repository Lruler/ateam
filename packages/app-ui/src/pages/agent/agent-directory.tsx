import { useId, useState, useLayoutEffect, useRef } from "react";
import { runtimeCliLabel, type AgentDto } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { iconMarkup, useNativeBar } from "@/components/layout/native-page-bar";
import { paneChrome } from "@/components/layout/pane-chrome";
import { SidebarRowsSkeleton } from "@/components/layout/sidebar-skeleton";
import { Button } from "@/components/ui/button";
import { CreateAgentDialog } from "@/features/agents/components/create-agent-dialog";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useBotIndex } from "@/features/agents/automation/use-bot-index";
import { useAgents, useAgentPresence, useAgentRuntimeState } from "@/features/agents/hooks/hooks";
import { PRESENCE_TONE_DOT, agentWorkStatus } from "@/features/agents/model/presence-projection";
import { isGeneratedAgentHandle } from "@/lib/mention-resolution";
import { findAgentDirectPair, useDirectPairs } from "@/features/direct-pairs/hooks";
import { ArrowUpRightIcon, MessageIcon, PlusIcon, SearchIcon } from "@/icons";
import { t } from "@/lib/i18n";
import "./agent-directory.css";
import { getCurrentUserId } from "@/features/session/current-user";

export function AgentDirectory({
  visible,
  onSelectAgent,
  onMessageAgent,
}: {
  visible: boolean;
  onSelectAgent: (id: string) => void;
  onMessageAgent: (id: string) => void;
}) {
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = visible;
    return () => {
      live.current = false;
    };
  }, [visible]);
  const [createOpen, setCreateOpen] = useState(false);
  const directory = useAgents();
  const agents = directory.data ?? [];
  const avatars = useAgentAvatarObjectUrls(agents);
  const { signals } = useBotIndex(visible ? agents : []);
  const awaiting = new Set(signals.filter((s) => s.kind === "question").map((s) => s.agent.id));
  const title = t("agentPage.agents");
  const pairs = useDirectPairs();
  const [search, setSearch] = useState("");
  const term = search.trim().toLocaleLowerCase();
  const results = term
    ? agents.filter((a) =>
        [a.display_name, a.name, a.description, runtimeCliLabel(a.runtime)].some((s) =>
          s?.toLocaleLowerCase().includes(term),
        ),
      )
    : agents;

  const newAgentLabel = t("agentPage.newAgent2");
  const native = useNativeBar(
    {
      title,
      titleAction: null,
      actions: createOpen
        ? []
        : [[{ id: "new-agent", label: newAgentLabel, icon: iconMarkup(PlusIcon) }]],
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
      {createOpen ? (
        <CreateAgentDialog
          inline
          open
          onOpenChange={setCreateOpen}
          onCreated={(id) => {
            if (live.current) onSelectAgent(id);
          }}
        />
      ) : (
        <div className="agent-directory-content agent-activity-column">
          <header className="agent-directory-header">
            <h1 className={native.active ? "sr-only" : undefined}>
              {title}
              {!!agents.length && <small>{agents.length}</small>}
            </h1>
            {!!agents.length && (
              <label className="agent-directory-search">
                <SearchIcon aria-hidden />
                <input
                  type="search"
                  aria-label={t("agentPage.findMember")}
                  placeholder={t("agentPage.findMember")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
            )}
            {!native.active ? (
              <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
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
          ) : !results.length ? (
            <p role="status" className="agent-directory-empty">
              {t("agentPage.noMatches")}
            </p>
          ) : (
            <ul className="agent-directory-list" aria-label={title}>
              {results.map((agent) => {
                const pair = findAgentDirectPair(pairs, agent.id);
                const canMessage = pair
                  ? !pair.read_only && pair.counterpart.status === "active"
                  : agent.session_scope === "agent";
                return (
                  <li key={agent.id}>
                    <AgentDirectoryRow
                      needsReply={awaiting.has(agent.id)}
                      watch={visible && agent.created_by_user_id === getCurrentUserId()}
                      agent={agent}
                      message={canMessage ? () => onMessageAgent(agent.id) : undefined}
                      avatarUrl={avatars.get(agent.id) ?? null}
                      onSelect={() => onSelectAgent(agent.id)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </main>
  );
}

function AgentDirectoryRow({
  watch,
  needsReply,
  agent,
  avatarUrl,
  onSelect,
  message,
}: {
  watch: boolean;
  needsReply: boolean;
  message?: () => void;
  agent: AgentDto;
  avatarUrl: string | null;
  onSelect: () => void;
}) {
  const id = useId();
  const presence = useAgentPresence(agent.id);
  const runtime = useAgentRuntimeState(agent.id, { enabled: watch, interval: 30000 });
  const status = agentWorkStatus(
    presence,
    watch && !runtime.isError ? runtime.data?.seats : undefined,
    needsReply,
  );
  const label = agent.display_name.trim() || agent.name;
  const description =
    agent.description?.trim() || (!isGeneratedAgentHandle(agent.name) ? `@${agent.name}` : null);
  return (
    <>
      <button
        type="button"
        className="agent-directory-row focus-outline"
        aria-labelledby={id}
        aria-describedby={`${id}-meta${description ? ` ${id}-description` : ""}${status ? ` ${id}-status` : ""}`}
        onClick={onSelect}
      >
        <span className="agent-directory-strip">
          <span className="agent-directory-portrait">
            <AgentAvatar
              runtime={agent.runtime}
              size={AVATAR_PX.profileCompact}
              avatarObjectUrl={avatarUrl}
              alt=""
            />
          </span>
          {status && (
            <span
              className="agent-directory-status"
              id={`${id}-status`}
              aria-label={status.a11yLabel}
              title={status.detail}
            >
              <i aria-hidden className={PRESENCE_TONE_DOT[status.tone]} />
              {status.label}
            </span>
          )}
          <ArrowUpRightIcon className="agent-directory-chevron" aria-hidden />
        </span>
        <strong dir="auto" id={id} title={label}>
          {label}
        </strong>
        <span className="agent-directory-meta" id={`${id}-meta`}>
          {runtimeCliLabel(agent.runtime)} ·{" "}
          {t(
            agent.session_scope === "agent"
              ? "agentPage.acrossConversations"
              : "agentPage.perConversation",
          )}
        </span>
        {description && (
          <span
            className="agent-directory-bio"
            id={`${id}-description`}
            dir="auto"
            title={description}
          >
            {description}
          </span>
        )}
      </button>
      {message && (
        <button
          type="button"
          className="agent-directory-chat focus-outline"
          onClick={message}
          aria-label={t("agents.openAgentPrivateChat", { name: label })}
        >
          <MessageIcon aria-hidden />
          {t("agents.sendDirectMessage")}
        </button>
      )}
    </>
  );
}
