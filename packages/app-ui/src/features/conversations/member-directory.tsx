import { useRef, useState } from "react";
import {
  runtimeLabel,
  type AgentSessionScope,
  type ConversationAgentRuntimeDto,
  type RuntimeKind,
} from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { UserAvatar } from "@/components/user-avatar";
import { ChevronDownIcon, DirectMessageIcon, SearchIcon, SettingsIcon } from "@/icons";
import {
  useViewerUser,
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
} from "@/features/session/hooks";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import { useAgentHomeChat } from "@/features/agents/hooks/use-agent-home-chat";
import { normalizeMemberQuery } from "@/features/workspaces/member-search";
import { projectPresence, type PresenceDisplay } from "@/features/agents/model/presence-projection";
import { projectMemberRuntimeStatus } from "@/features/agents/model/member-runtime-status";
import { useAgentAvailability, useAgentPresence } from "@/features/agents/hooks/hooks";
import { routes, useNav } from "@/router";
import { t } from "@/lib/i18n";

type MemberIdentity = {
  id: string;
  name: string;
  displayName: string;
  avatarUrl: string | null;
};

export type DirectoryMember = MemberIdentity &
  (
    | {
        kind: "agent";
        runtime: RuntimeKind;
        scope?: AgentSessionScope;
        description?: string | null;
      }
    | { kind: "human"; role?: string }
  );
type MemberFilter = "all" | DirectoryMember["kind"];

function MemberAvatar({ member, size }: { member: DirectoryMember; size: number }) {
  return member.kind === "agent" ? (
    <AgentAvatar runtime={member.runtime} size={size} avatarObjectUrl={member.avatarUrl} alt="" />
  ) : (
    <UserAvatar size={size} avatarObjectUrl={member.avatarUrl} alt="" />
  );
}

type ConversationPresence = {
  runtime: readonly ConversationAgentRuntimeDto[] | undefined;
};

function StatusFact({ display }: { display: PresenceDisplay | null }) {
  return display ? (
    <div>
      <dt>{t("conversationShell.memberDirectoryStatus")}</dt>
      <dd title={display.detail} aria-label={display.a11yLabel}>
        {display.label}
      </dd>
    </div>
  ) : null;
}

function ProjectAgentStatus({ agentId }: { agentId: string }) {
  const presence = useAgentPresence(agentId);
  return <StatusFact display={presence ? projectPresence({ scope: "global", presence }) : null} />;
}

function ConversationAgentStatus({ agentId, runtime }: ConversationPresence & { agentId: string }) {
  const availability = useAgentAvailability(agentId);
  return (
    <StatusFact
      display={projectPresence({
        scope: "conversation",
        runtime: projectMemberRuntimeStatus({ membership: "member", runtime, agentId }),
        availability,
      })}
    />
  );
}

function MessageMember({ member, viewerId }: { member: DirectoryMember; viewerId: string | null }) {
  const nav = useNav();
  const pairs = useDirectPairs();
  const { chat: home } = useAgentHomeChat(
    viewerId && member.kind === "agent" && member.scope === "conversation" ? member.id : null,
  );
  const direct = pairs.find(
    ({ counterpart, read_only }) =>
      counterpart.kind === member.kind &&
      counterpart.id === member.id &&
      counterpart.status === "active" &&
      !read_only,
  );
  if (
    !viewerId ||
    (member.kind === "human" && member.id === viewerId) ||
    (member.kind === "agent" && member.scope !== "agent" && !home && !direct)
  )
    return null;
  return (
    <button
      className="member-directory-action"
      type="button"
      onClick={() => {
        if (direct) nav.toDirect(direct.conversation_id);
        else if (home) nav.toChannel(home.workspaceId, home.conversationId);
        else nav.toDirectDraft({ kind: member.kind, id: member.id });
      }}
    >
      <DirectMessageIcon aria-hidden className="size-3.5" />
      {t("agents.sendDirectMessage")}
    </button>
  );
}

export function MemberDirectory({
  context,
  members,
  status,
  retry,
  conversation,
}: {
  context?: string;
  members: readonly DirectoryMember[];
  status: "ready" | "loading" | "error";
  retry?: () => void;
  conversation?: ConversationPresence;
}) {
  const nav = useNav();
  const { data: viewer } = useViewerUser();
  const viewerId =
    viewer &&
    !isBackendUnreachable(viewer) &&
    !isRegistrationRequired(viewer) &&
    !isUpdateRequired(viewer)
      ? viewer.id
      : null;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MemberFilter>("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const results = useRef<HTMLUListElement | null>(null);
  const filterOptions: [MemberFilter, string][] = [
    ["all", t("conversationShell.all")],
    ["agent", t("conversationShell.agents")],
    ["human", t("conversationShell.memberDirectoryPeople")],
  ];
  const search = normalizeMemberQuery(query.normalize("NFKC"));
  const visible =
    status === "ready"
      ? members.filter((member) => {
          if (filter !== "all" && member.kind !== filter) return false;
          const role = member.kind === "human" ? member.role : runtimeLabel(member.runtime);
          return [member.name, member.displayName, role].some((part) =>
            normalizeMemberQuery((part ?? "").normalize("NFKC")).includes(search),
          );
        })
      : [];

  return (
    <section className="member-directory-roster">
      <div className="member-directory-controls">
        <div className="member-directory-context">
          {context && status === "ready" ? <strong title={context}>{context}</strong> : null}
          {context && status === "ready" ? <span aria-hidden>·</span> : null}
          {status === "ready" ? (
            <span>{t("conversationShell.memberDirectoryCount", { count: members.length })}</span>
          ) : null}
        </div>
        <label className="member-directory-search">
          <SearchIcon aria-hidden className="size-4 shrink-0" />
          <input
            type="search"
            aria-label={t("conversationShell.searchMembers")}
            placeholder={t("conversationShell.memberDirectorySearchHint")}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setExpanded(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown") return;
              const first = results.current?.querySelector<HTMLButtonElement>(
                ".member-directory-summary",
              );
              if (first) {
                event.preventDefault();
                first.focus();
              }
            }}
          />
        </label>
        <div
          className="member-directory-filters"
          role="group"
          aria-label={t("conversationShell.memberDirectoryFilter")}
        >
          {filterOptions.map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kind === filter}
              onClick={() => {
                setFilter(kind);
                setExpanded(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="member-directory-results">
        <div className="sr-only" role="status">
          {status === "ready"
            ? t("conversationShell.memberDirectoryCount", { count: visible.length })
            : ""}
        </div>
        {status === "loading" ? (
          <p role="status">{t("conversationShell.memberDirectoryLoading")}</p>
        ) : null}
        {status === "error" ? (
          <div role="alert" className="member-directory-empty">
            <p>{t("conversationShell.memberDirectoryUnavailable")}</p>
            {retry ? (
              <button type="button" className="member-directory-action" onClick={retry}>
                {t("common.retry")}
              </button>
            ) : null}
          </div>
        ) : null}
        {status === "ready" && !visible.length ? (
          <p className="member-directory-empty">
            {search || members.length
              ? t("conversationShell.memberDirectoryNoMatches")
              : t("workspaces.noMembersYet")}
          </p>
        ) : null}
        <ul ref={results}>
          {visible.map((member) => {
            const memberKey = `${member.kind}:${member.id}`;
            const isSelf = member.kind === "human" && member.id === viewerId;
            const isExpanded = memberKey === expanded;
            const label = member.displayName.trim() || member.name;
            return (
              <li key={memberKey} data-member-kind={member.kind}>
                <button
                  className="member-directory-summary"
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded(isExpanded ? null : memberKey)}
                >
                  <MemberAvatar member={member} size={34} />
                  <span className="member-directory-identity">
                    <strong>
                      {label}
                      {isSelf ? <small> · {t("conversationShell.you")}</small> : null}
                    </strong>
                    <span>
                      {member.kind === "agent"
                        ? runtimeLabel(member.runtime)
                        : member.role || t("conversationShell.memberDirectoryPeople")}
                    </span>
                  </span>
                  <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
                </button>
                {isExpanded ? (
                  <div className="member-directory-profile">
                    {member.kind === "agent" && member.description ? (
                      <p>{member.description}</p>
                    ) : null}
                    <dl>
                      <div>
                        <dt>{t("conversationShell.memberDirectoryHandle")}</dt>
                        <dd>@{member.name}</dd>
                      </div>
                      {member.kind === "agent" ? (
                        conversation ? (
                          <ConversationAgentStatus
                            agentId={member.id}
                            runtime={conversation.runtime}
                          />
                        ) : (
                          <ProjectAgentStatus agentId={member.id} />
                        )
                      ) : null}
                      {member.kind === "agent" && member.scope ? (
                        <div>
                          <dt>{t("conversationShell.memberDirectoryContext")}</dt>
                          <dd>
                            {t(
                              member.scope === "agent"
                                ? "conversationShell.memberDirectoryContextAgent"
                                : "conversationShell.memberDirectoryContextConversation",
                            )}
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                    <div className="member-directory-row-actions">
                      <MessageMember member={member} viewerId={viewerId} />
                      {member.kind === "agent" ? (
                        <button
                          className="member-directory-action"
                          type="button"
                          onClick={() => {
                            nav.go(routes.membersAgent(member.id) + "?view=activity");
                          }}
                        >
                          {t("conversationShell.memberDirectoryAgentActivity")}
                        </button>
                      ) : null}
                      {isSelf ? (
                        <button
                          className="member-directory-action"
                          type="button"
                          onClick={() => {
                            nav.toSettings();
                          }}
                        >
                          <SettingsIcon aria-hidden className="size-3.5" />
                          {t("conversationShell.memberDirectoryAccount")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
