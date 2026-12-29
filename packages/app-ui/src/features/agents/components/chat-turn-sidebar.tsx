import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import dayjs from "dayjs";
import type { ChatTurnPage, TurnContext } from "@ateam/shared";
import { AVATAR_PX } from "@/components/avatar-scale";
import { AgentAvatar } from "@/components/agent-avatar";
import type { TurnSelection } from "@/features/conversation-shell/turn-workspace";
import { wsConversationSideScope } from "@/features/realtime/conversation-scope";
import { useInterest } from "@/features/realtime/interest-registry";
import { getCurrentUserId } from "@/features/session/current-user";
import { ChevronLeftIcon, ChevronRightIcon, LayersIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { useAgentAvatarObjectUrl } from "../hooks/avatar-hooks";
import { useAgents } from "../hooks/hooks";
import {
  chatTurnKey,
  mergeChatTurns,
  readChatTurns,
  selectedTurn,
  type ChatChoice,
} from "../model/chat-turns";
import { TurnOverview, useTurnContext } from "./turn-context-panel";
import { TurnMaterialList, type MaterialTab } from "./turn-materials";
import "./chat-turn-sidebar.css";

// A stopped daemon can leave a receipt without a terminal event. Such
// records stay visible but should not keep polling for the entire retention period.
function hasRecentOpenTurn(page?: ChatTurnPage) {
  return page?.turns.some((turn) => !turn.complete && turn.at > Date.now() - 5 * 60 * 1000);
}

type Props = {
  room: string;
  selection: TurnSelection;
  onSelect: (selection: TurnSelection) => void;
  onHighlight: (ids: readonly string[]) => void;
};

export function ChatTurnSidebar({ room, selection, onSelect, onHighlight }: Props) {
  useInterest(wsConversationSideScope(room));
  const [tab, setTab] = useState<MaterialTab>("context");
  const prefix = [...chatTurnKey(room), getCurrentUserId()];
  const feed = useInfiniteQuery({
    queryKey: [...prefix, "list"],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ signal, pageParam }) => readChatTurns(room, signal, pageParam),
    getNextPageParam: (page) => page.next_before_id ?? undefined,
    retry: false,
    gcTime: 0,
    // Shared runtimes may finish on a different side scope.
    refetchInterval: (query) => (hasRecentOpenTurn(query.state.data?.pages[0]) ? 5000 : false),
  });
  const pages = feed.data?.pages;
  const listed = useMemo(() => mergeChatTurns(pages ?? []), [pages]);
  const lookup =
    typeof selection === "object" && !!pages && !selectedTurn(listed, selection)
      ? selection.reply
      : undefined;
  const exact = useQuery({
    queryKey: [...prefix, "reply", lookup],
    enabled: !!lookup,
    queryFn: ({ signal }) => readChatTurns(room, signal, undefined, lookup),
    retry: false,
    gcTime: 0,
    refetchInterval: (q) => (hasRecentOpenTurn(q.state.data) ? 5000 : false),
  });
  const turns = useMemo(
    () => (lookup && exact.data ? mergeChatTurns([...(pages ?? []), exact.data]) : listed),
    [lookup, exact.data, pages, listed],
  );
  const choice = selectedTurn(turns, selection);
  const index = choice ? turns.indexOf(choice) : -1;
  const loading = feed.isPending || (!!lookup && exact.isPending);
  const failed = feed.isError || (!!lookup && exact.isError);
  useEffect(() => {
    onHighlight(
      !failed && choice ? (typeof selection === "object" ? [selection.reply] : choice.replies) : [],
    );
  }, [onHighlight, choice, selection, failed]);
  function select(i: number) {
    const turn = turns[i];
    if (!turn) return;
    onSelect(
      i === 0
        ? "latest"
        : turn.replies.length
          ? { reply: turn.replies[0]!, agent: turn.agentId }
          : turn.pending
            ? (turn.receipts[0] ?? turn.id)
            : turn.id,
    );
  }
  return (
    <aside className="turn-sidebar" aria-label={t("agents.turnSummary")}>
      <div className="turn-sidebar-nav">
        {choice && !failed && (
          <TurnPicker choice={choice} turns={turns} index={index} select={select} />
        )}
        {feed.hasNextPage && (
          <button
            type="button"
            className="turn-load"
            disabled={feed.isFetching}
            onClick={() => void feed.fetchNextPage()}
          >
            {t(feed.isFetchingNextPage ? "agents.loading" : "agents.loadEarlier")}
          </button>
        )}
        {!choice && selection !== "latest" && (
          <button type="button" className="turn-load" onClick={() => onSelect("latest")}>
            {t("agents.latestTurn")}
          </button>
        )}
      </div>
      {failed ? (
        <Status retry={() => void (feed.isError ? feed : exact).refetch()} />
      ) : loading ? (
        <Status />
      ) : choice ? (
        <TurnDetails key={choice.id} choice={choice} tab={tab} change={setTab} />
      ) : (
        <p className="turn-context-status" role="status">
          {t(selection === "latest" ? "agents.noTurns" : "agents.unmatchedReply")}
        </p>
      )}
    </aside>
  );
}

function Status({ retry }: { retry?: () => void }) {
  return (
    <p className="turn-context-status" role={retry ? "alert" : "status"}>
      {retry ? (
        <>
          {t("agents.contextError")}
          <button type="button" onClick={retry}>
            {t("common.retry")}
          </button>
        </>
      ) : (
        t("agents.loading")
      )}
    </p>
  );
}

function TurnPicker({
  choice,
  turns,
  index,
  select,
}: {
  choice: ChatChoice;
  turns: ChatChoice[];
  index: number;
  select: (i: number) => void;
}) {
  const agent = useAgents().data?.find((a) => a.id === choice.agentId);
  const url = useAgentAvatarObjectUrl(agent?.avatar_url);
  return (
    <div className="turn-picker">
      <label>
        {agent ? (
          <AgentAvatar runtime={agent.runtime} avatarObjectUrl={url} size={AVATAR_PX.lg} />
        ) : (
          <LayersIcon className="size-5" />
        )}
        <span>
          <b>{choice.name}</b>
          <small>
            {dayjs(choice.at).format("MM-DD HH:mm:ss")}
            {choice.pending
              ? " · " + t("agents.contextPending")
              : index === 0
                ? " · " + t("agents.contextLatest")
                : ""}
          </small>
        </span>
        <ChevronRightIcon className="size-3.5 rotate-90" />
        <select
          aria-label={t("agents.contextSelect")}
          value={index}
          onChange={(e) => select(Number(e.currentTarget.value))}
        >
          {turns.map((turn, i) => (
            <option key={turn.id} value={i}>
              {turn.name} · {dayjs(turn.at).format("MM-DD HH:mm:ss")}
              {turn.pending ? " · " + t("agents.contextPending") : ""}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        aria-label={t("agents.contextOlder")}
        disabled={index === turns.length - 1}
        onClick={() => select(index + 1)}
      >
        <ChevronLeftIcon className="size-4" />
      </button>
      <button
        type="button"
        aria-label={t("agents.contextNewer")}
        disabled={index === 0}
        onClick={() => select(index - 1)}
      >
        <ChevronRightIcon className="size-4" />
      </button>
    </div>
  );
}

function TurnDetails({
  choice,
  tab,
  change,
}: {
  choice: ChatChoice;
  tab: MaterialTab;
  change: (tab: MaterialTab) => void;
}) {
  const query = useTurnContext(choice);
  if (query.isError) return <Status retry={() => void query.refetch()} />;
  if (!query.data) return <Status />;
  return <TurnMaterials data={query.data} choice={choice} tab={tab} change={change} />;
}

export function TurnMaterials({
  data,
  choice,
  tab,
  change,
}: {
  data: TurnContext;
  choice: ChatChoice;
  tab: MaterialTab;
  change: (tab: MaterialTab) => void;
}) {
  return (
    <div className="turn-context-scroll">
      <TurnOverview data={data} usage={choice.usage} />
      <TurnMaterialList data={data} tab={tab} change={change} />
      {tab === "context" && (
        <p className="turn-context-footnote">
          {t("agents.contextDescription")} {choice.usage && t("agents.contextTokensNote")}
        </p>
      )}
    </div>
  );
}
