import { useDeferredValue, useRef, useState } from "react";
import type { AgentDto, SearchIdentity } from "@ateam/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchIcon } from "@/icons";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useAgents } from "@/features/agents/hooks/hooks";
import { agentHomeChat } from "@/features/agents/hooks/use-agent-home-chat";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import { useDirectPairs } from "@/features/direct-pairs/hooks";
import type { DirectMessageTarget } from "@/features/direct-pairs/target";
import { useMessageSearch } from "@/features/search/hooks";
import { useLocalPreviewOverlay } from "@/features/local-preview/local-preview-context";
import { SearchResultItem } from "@/features/search/search-result-item";
import { useChannelsAcrossWorkspaces, useWorkspaces } from "@/features/workspaces/hooks";
import { matchesCandidate, normalizeMemberQuery } from "@/features/workspaces/member-search";
import { t } from "@/lib/i18n";
import { useNav } from "@/router";

const NO_AGENTS: ReadonlyMap<string, AgentDto> = new Map();
const NO_AVATARS: ReadonlyMap<string, string | null> = new Map();
const NO_IDENTITIES: SearchIdentity[] = [];

export function DirectPickerDialog({
  onClose,
  restoreFocus,
}: {
  onClose: () => void;
  restoreFocus: () => void;
}): JSX.Element {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const navigating = useRef(false);
  useLocalPreviewOverlay(true);
  const deferred = useDeferredValue(query.trim());
  const currentQuery = deferred === query.trim();
  const searchQuery = normalizeMemberQuery(deferred);
  const search = useMessageSearch({ q: deferred, limit: 20, include_identities: true });
  const agentDirectory = useAgents({ enabled: !!searchQuery });
  const workspaceDirectory = useWorkspaces({ enabled: !!searchQuery });
  const ownedHomes = new Map(
    workspaceDirectory.data
      ?.filter(
        (workspace) =>
          workspace.owner_agent_id &&
          workspace.archived_at === null &&
          workspace.dm_channel_ids.length,
      )
      .map((workspace) => [workspace.owner_agent_id, workspace]),
  );
  const homeCandidates =
    searchQuery && !agentDirectory.isError && !workspaceDirectory.isError
      ? (agentDirectory.data ?? []).flatMap((agent) => {
          const home = ownedHomes.get(agent.id);
          return home &&
            agent.session_scope === "conversation" &&
            matchesCandidate({ kind: "agent", agent }, searchQuery)
            ? [{ agent, home }]
            : [];
        })
      : [];
  const homeChannels = useChannelsAcrossWorkspaces(homeCandidates.map(({ home }) => home.id));
  const homeChats = new Map<string, NonNullable<ReturnType<typeof agentHomeChat>>>();
  const privateAgents: Extract<SearchIdentity, { kind: "agent" }>[] = [];
  homeCandidates.forEach(({ agent, home }, index) => {
    const result = homeChannels[index];
    const chat = result && !result.isError && result.data ? agentHomeChat(home, result.data) : null;
    if (!chat) return;
    homeChats.set(agent.id, chat);
    privateAgents.push({
      kind: "agent",
      id: agent.id,
      name: agent.name,
      display_name: agent.display_name || agent.name,
      avatar_url: agent.avatar_url ?? null,
      runtime: agent.runtime,
    });
  });

  const remoteAgents = search.isError
    ? NO_IDENTITIES
    : (search.data?.identities?.agents.results ?? NO_IDENTITIES);
  const agents = [
    ...remoteAgents,
    ...privateAgents.filter(({ id }) => !remoteAgents.some((agent) => agent.id === id)),
  ];
  const humans = search.isError
    ? NO_IDENTITIES
    : (search.data?.identities?.humans.results ?? NO_IDENTITIES);
  const agentAvatars = useAgentAvatarObjectUrls(agents);
  const humanAvatars = useUserAvatarObjectUrls(humans);
  const pairs = useDirectPairs();
  const nav = useNav();
  const matches = currentQuery ? [...humans, ...agents] : [];
  const pending =
    !currentQuery ||
    search.isFetching ||
    (!!searchQuery &&
      (agentDirectory.isPending ||
        workspaceDirectory.isPending ||
        homeChannels.some((result) => result.isPending)));
  const failedHomeChannels = homeChannels.filter((result) => result.isError);
  const failed =
    search.isError ||
    agentDirectory.isError ||
    workspaceDirectory.isError ||
    failedHomeChannels.length > 0;

  function retrySearch() {
    if (search.isError) void search.refetch();
    if (agentDirectory.isError) void agentDirectory.refetch();
    if (workspaceDirectory.isError) void workspaceDirectory.refetch();
    for (const result of failedHomeChannels) void result.refetch();
  }

  function openDirect(target: DirectMessageTarget) {
    const home = target.kind === "agent" ? homeChats.get(target.id) : undefined;
    const pair = pairs.find(
      ({ counterpart }) => counterpart.kind === target.kind && counterpart.id === target.id,
    );
    navigating.current = true;
    onClose();
    if (home) nav.toChannel(home.workspaceId, home.conversationId);
    else if (pair) nav.toDirect(pair.conversation_id);
    else nav.toDirectDraft(target);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="ateam-direct-picker"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!navigating.current) restoreFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("chat.startDirectMessage")}</DialogTitle>
        </DialogHeader>
        <form
          className="ateam-direct-search"
          onSubmit={(event) => {
            event.preventDefault();
            if (matches[0]) openDirect(matches[0]);
          }}
        >
          <SearchIcon aria-hidden className="size-4 shrink-0 text-text-muted" />
          <Input
            ref={input}
            aria-label={t("chat.searchDirectRecipients")}
            placeholder={t("chat.searchDirectRecipients")}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </form>
        {matches.length > 0 ? (
          <ul className="ateam-direct-results">
            {matches.map((identity) => (
              <li key={identity.kind + ":" + identity.id}>
                <SearchResultItem
                  item={{ kind: "identity", candidate: identity }}
                  query={deferred}
                  agentsById={NO_AGENTS}
                  ownerAgentAvatarUrls={NO_AVATARS}
                  agentAvatarUrls={agentAvatars}
                  userAvatarUrls={humanAvatars}
                  onClick={() => openDirect(identity)}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {query.trim() && (matches.length === 0 || failed) ? (
          <div className="ateam-direct-progress" role="status">
            {pending ? (
              t("common.loading")
            ) : failed ? (
              <>
                <span>{t("chat.searchFailed")}</span>
                <Button variant="ghost" size="sm" onClick={retrySearch}>
                  {t("common.retry")}
                </Button>
              </>
            ) : (
              t("chat.noMatches")
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
