import * as Popover from "@radix-ui/react-popover";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { type AgentDto, temporaryModelId } from "@ateam/shared";
import { useEffect, useRef, useSyncExternalStore } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { AgentAvatar } from "@/components/agent-avatar";
import { PaneShell } from "@/components/layout/pane-shell";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useAgents } from "@/features/agents/hooks/hooks";
import {
  connectingRefetchIntervalMs,
  useBackendInfoSnapshot,
} from "@/features/computers/hooks/hooks";
import { useRuntimeModels } from "@/features/computers/hooks/use-runtime-models";
import { getCurrentUserId } from "@/features/session/current-user";
import {
  AbilityChips,
  AbilityPicker,
  useAbilityStatus,
} from "@/features/messages/components/composer-abilities";
import { HomeQuestion, LeadControls, pendingLabel } from "./task-controls";
import { fileTypes } from "./task-turn";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  AttachFileIcon,
  CloseIcon,
  CheckIcon,
  ChevronUpIcon,
  DeleteIcon,
  InfoIcon,
  LockIcon,
  RefreshIcon,
  TemporaryChatIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { useCoarsePointer, useCompactLayout } from "@/navigation/layout";
import { usePageLive } from "@/navigation/page-stack";
import { routes, useNav } from "@/router";
import { full, type HomeConversation, type Target } from "./conversation";
import { rememberAgent, useHomeSession } from "./session";
import "./chat-home.css";

const nameOf = (agent: AgentDto) => agent.display_name || agent.name;

export function ChatHome() {
  const session = useHomeSession();
  const nav = useNav();
  useEffect(() => {
    if (session === null) nav.go(routes.chat(), { replace: true });
  }, [nav, session]);
  return session ? <HomeWindow session={session} /> : null;
}

function HomeWindow({ session }: { session: HomeConversation }) {
  const nav = useNav();
  const compact = useCompactLayout();
  const live = usePageLive();
  const coarse = useCoarsePointer();
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const { target, selectedId, turns, draft, pending, error, options, traces } = state;
  const { skills, peers, files } = options;
  const viewer = getCurrentUserId();
  const host = useBackendInfoSnapshot({ pollWhileConnecting: live });
  const hostId = host.data?.local_host_id;
  // Model discovery needs the local daemon's connection on a cold launch.
  const connecting = connectingRefetchIntervalMs(host.data ?? null) !== false;
  const owned = useAgents({ scope: "owned" });
  const agents = (owned.data ?? []).filter(
    (a) =>
      a.host_id === hostId &&
      a.materialization_status === "active" &&
      a.deletion_started_at == null,
  );
  const avatars = useAgentAvatarObjectUrls(agents);
  const models = useRuntimeModels(hostId ?? null, "claude", {
    enabled: live && !connecting && agents.length > 0,
  });
  const choices = agents.map((a) => ({
    agent: a,
    model: models.hasLoaded ? temporaryModelId(a.model, models.suggestions) : null,
  }));
  const current = choices.find((c) => c.agent.id === selectedId);
  // Don't redirect an in-progress question if the selected agent disappears.
  const selected =
    target || ((draft || skills || peers || files.length) && selectedId) || current?.model
      ? current
      : (choices.find((c) => c.model && c.agent.runtime === "claude") ?? current);
  const agent = selected?.agent;
  const model = selected?.model;
  const changed =
    !!target &&
    (target.agentId !== agent?.id || target.model !== model || target.runtime !== agent?.runtime);
  const loading =
    host.isPending || owned.isPending || connecting || (models.isFetching && !models.hasLoaded);
  const unavailable =
    !hostId || host.isError || owned.isError || (!models.hasLoaded && agents.length > 0);
  const limited = full(state);
  const input = useRef<HTMLTextAreaElement>(null);
  const skillTrigger = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const busy = !!pending;
  const ready = !!agent && !!model && !changed && !busy && !loading && !unavailable;
  const skillAgents = agent ? [agent] : [];
  const skillStatus = useAbilityStatus(skillAgents, skills);
  const skillControls = {
    agents: skillAgents,
    selected: skills,
    disabled: busy,
    change: (value: typeof skills) => session.configure({ skills: value }, agent?.id),
    resume: () => input.current?.focus(),
  };
  const others = choices.flatMap(({ agent: a, model: id }) =>
    id && a.id !== agent?.id
      ? [{ agentId: a.id, name: nameOf(a), runtime: a.runtime, model: id }]
      : [],
  );
  const stalePeer = peers?.some(
    (p) =>
      !others.some(
        (a) => a.agentId === p.agentId && a.runtime === p.runtime && a.model === p.model,
      ),
  );
  const canSend =
    ready &&
    !!draft.trim() &&
    !limited &&
    skillStatus === "ready" &&
    !stalePeer &&
    (!peers || !!peers.length);
  const active = !!target;
  const service = agent && agent.runtime !== "claude" && model;
  const prompt = loading
    ? t("chat.tempBusy")
    : unavailable
      ? t("chat.tempNoService")
      : !agents.length
        ? t("chat.tempNoAgent")
        : !agent || !model
          ? t("chat.tempChoose")
          : active
            ? t("chat.tempNext")
            : t("chat.tempAsk");

  useEffect(() => {
    if (live && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [turns, pending, live]);
  useEffect(() => {
    if (live && !coarse && ready) input.current?.focus({ preventScroll: true });
  }, [live, coarse, ready, active]);

  function avatar(person: AgentDto | Target, size = 26) {
    const id = "agentId" in person ? person.agentId : person.id;
    return (
      <AgentAvatar size={size} runtime={person.runtime} avatarObjectUrl={avatars.get(id)} alt="" />
    );
  }
  function submit() {
    if (!canSend || !agent || !model || !viewer) return;
    rememberAgent(viewer, agent.id);
    void session.send(
      target ?? { agentId: agent.id, runtime: agent.runtime, model, name: nameOf(agent) },
    );
  }
  function refresh() {
    void host.refetch();
    void owned.refetch();
    void models.refresh();
  }
  const problemKeys = {
    file: "chat.tempFileError",
    skill: "chat.tempSkillError",
    plan: "chat.tempPlanError",
    limit: "chat.tempContextLimit",
    role: "chat.tempRoleError",
    request: "chat.tempFailed",
    unavailable: "chat.tempUnavailable",
    tool: "chat.tempToolError",
    toolLimit: "chat.tempToolLimit",
    timeout: "chat.tempTimeout",
    busy: "chat.tempThrottled",
    authentication: "chat.tempAuthError",
    incomplete: "chat.tempIncomplete",
  } as const;
  const problem = stalePeer
    ? t("chat.tempPeersChanged")
    : error
      ? t(problemKeys[error])
      : limited
        ? t("chat.tempLimit")
        : changed && !loading && !unavailable
          ? t("chat.tempChanged")
          : null;
  return (
    <PaneShell role="chat" className="home-chat">
      <div className="home-header">
        {compact && (
          <button
            type="button"
            className="home-icon"
            aria-label={t("chat.tempChatList")}
            onClick={() => nav.go(routes.chat())}
          >
            <ArrowLeftIcon className="size-4" />
          </button>
        )}
        <TemporaryChatIcon aria-hidden className="size-[18px]" />
        <strong>{t("chat.temporary")}</strong>
        <Popover.Root>
          <Popover.Trigger className="home-icon" aria-label={t("chat.tempAbout")}>
            <InfoIcon className="size-4" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              sideOffset={8}
              collisionPadding={12}
              className="home-info"
              aria-label={t("chat.tempAbout")}
            >
              <p>{t("chat.tempIntro")}</p>
              <p>{t("chat.tempPrivacy")}</p>
              <p>
                {t("chat.tempProvider")}
                {model && " · " + model}
              </p>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {active && (
          <button className="home-clear" type="button" onClick={() => session.end()}>
            <DeleteIcon className="size-4" aria-hidden />
            {t("chat.tempEnd")}
          </button>
        )}
      </div>
      <div className="home-body" data-chatting={active} ref={scroll}>
        {!target ? (
          <div className="home-intro">
            <div className="home-orbit" aria-hidden>
              {agent ? avatar(agent, 98) : <TemporaryChatIcon className="size-11" />}
            </div>
            <h1>{t("chat.tempTitle")}</h1>
            <div className="home-scope">
              <LockIcon aria-hidden className="size-3.5" />
              {t("chat.tempScope")}
            </div>
          </div>
        ) : (
          <div className="home-log" role="log" aria-live="polite">
            {turns.map((turn, index) =>
              turn.role === "user" ? (
                <HomeQuestion key={index} trace={traces[index / 2]!} name={target.name} />
              ) : (
                <div key={index} className="home-answer">
                  {avatar(target, 36)}
                  <div className="min-w-0">
                    <strong>{target.name}</strong>
                    <div className="markdown-body">
                      <ReactMarkdown
                        skipHtml
                        disallowedElements={["img", "a"]}
                        unwrapDisallowed
                        remarkPlugins={[remarkGfm, remarkBreaks]}
                      >
                        {turn.content}
                      </ReactMarkdown>
                    </div>
                  </div>
                </div>
              ),
            )}
            {pending && (
              <>
                <HomeQuestion trace={pending} name={target.name} pending decide={session.decide} />
                <div className="home-answer items-center">
                  {avatar(target, 36)}
                  <span>{pendingLabel(pending)}</span>
                </div>
              </>
            )}
          </div>
        )}
        <div className="home-footer">
          {problem && (
            <div className="home-problem" role="alert">
              {problem}
            </div>
          )}
          <div
            className="home-input"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => {
              if (event.dataTransfer.files.length) {
                event.preventDefault();
                session.addFiles(Array.from(event.dataTransfer.files), agent?.id);
              }
            }}
          >
            {!busy && (
              <>
                {files.length > 0 && (
                  <div className="home-files">
                    {files.map((file, index) => (
                      <button
                        key={index}
                        type="button"
                        title={file.name}
                        onClick={() =>
                          session.configure({ files: files.filter((_, i) => i !== index) })
                        }
                      >
                        <span>{file.name}</span>
                        <CloseIcon className="size-3" />
                      </button>
                    ))}
                  </div>
                )}
                <AbilityChips {...skillControls} invalid={skillStatus === "invalid"} />
              </>
            )}
            <textarea
              ref={input}
              rows={2}
              aria-label={prompt}
              placeholder={prompt}
              value={draft}
              disabled={busy}
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault();
                  session.addFiles(Array.from(e.clipboardData.files), agent?.id);
                }
              }}
              onChange={(e) => session.edit(e.target.value, agent?.id)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "/" && skillTrigger.current) {
                  e.preventDefault();
                  skillTrigger.current.click();
                  return;
                }
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  !e.shiftKey &&
                  !e.repeat &&
                  (!coarse || e.metaKey || e.ctrlKey)
                ) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="home-tools">
              {target ? (
                <div className="home-fixed">
                  {avatar(target)}
                  <span>{target.name}</span>
                </div>
              ) : agents.length ? (
                <Menu.Root>
                  <Menu.Trigger
                    className="home-picker"
                    aria-label={t("chat.tempChoose") + (agent ? " · " + nameOf(agent) : "")}
                  >
                    {agent && avatar(agent)}
                    <span>{agent ? nameOf(agent) : t("chat.tempChoose")}</span>
                    <ChevronUpIcon aria-hidden className="size-3.5" />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content
                      className="home-menu"
                      side="top"
                      align="start"
                      sideOffset={8}
                      collisionPadding={12}
                      onCloseAutoFocus={(e) => {
                        if (!coarse) {
                          e.preventDefault();
                          input.current?.focus({ preventScroll: true });
                        }
                      }}
                    >
                      <Menu.Label>{t("chat.tempChoose")}</Menu.Label>
                      <Menu.RadioGroup
                        value={agent?.id ?? ""}
                        onValueChange={(id) => {
                          session.select(id);
                          if (viewer) rememberAgent(viewer, id);
                        }}
                      >
                        {choices.map(({ agent: a, model: id }) => (
                          <Menu.RadioItem
                            value={a.id}
                            key={a.id}
                            disabled={!id}
                            className="home-choice"
                            textValue={nameOf(a)}
                          >
                            {avatar(a, 34)}
                            <span>
                              <b>{nameOf(a)}</b>
                              <small>
                                {!a.model
                                  ? t("chat.tempAbsent")
                                  : !id
                                    ? loading
                                      ? t("chat.tempBusy")
                                      : t("chat.tempUnsupported")
                                    : a.runtime !== "claude"
                                      ? t("chat.tempProvider")
                                      : a.description || id}
                              </small>
                            </span>
                            <Menu.ItemIndicator>
                              <CheckIcon className="size-4" aria-hidden />
                            </Menu.ItemIndicator>
                          </Menu.RadioItem>
                        ))}
                      </Menu.RadioGroup>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu.Root>
              ) : null}
              <input
                hidden
                type="file"
                multiple
                ref={fileInput}
                accept={fileTypes}
                onChange={(e) => {
                  session.addFiles(Array.from(e.target.files ?? []), agent?.id);
                  e.target.value = "";
                }}
              />
              <button
                className="home-icon"
                type="button"
                aria-label={t("chat.tempAttach")}
                title={t("chat.tempAttach")}
                disabled={busy}
                onClick={() => fileInput.current?.click()}
              >
                <AttachFileIcon className="size-4" />
              </button>
              {agent && (
                <>
                  <AbilityPicker
                    key={agent.id}
                    {...skillControls}
                    triggerRef={skillTrigger}
                    preferred={agent.id}
                    avatars={avatars}
                    temporary
                  />
                  <LeadControls
                    key={"lead-" + agent.id}
                    name={nameOf(agent)}
                    disabled={busy}
                    choices={others}
                    peers={peers}
                    change={(next) => session.configure({ peers: next }, agent.id)}
                  />
                </>
              )}
              {!loading && (unavailable || error === "unavailable" || (agent && !model)) && (
                <button
                  type="button"
                  className="home-icon"
                  aria-label={t("chat.tempRetry")}
                  onClick={refresh}
                >
                  <RefreshIcon className="size-4" />
                </button>
              )}
              {!loading && !unavailable && !active && !choices.some((c) => c.model) && (
                <button
                  type="button"
                  className="home-manage"
                  onClick={() => nav.toUtilitySection("members")}
                >
                  {t("chat.tempAdd")}
                </button>
              )}
              <button
                type="button"
                className="home-send"
                aria-label={t("chat.tempSend")}
                onClick={submit}
                disabled={!canSend}
              >
                <ArrowUpIcon className="size-5" strokeWidth={2.3} />
              </button>
            </div>
          </div>
          {service && (
            <p className="home-service">
              {t("chat.tempProvider")} · {model}
            </p>
          )}
          {active && <div className="home-scope">{t("chat.tempScope")}</div>}
        </div>
      </div>
    </PaneShell>
  );
}
