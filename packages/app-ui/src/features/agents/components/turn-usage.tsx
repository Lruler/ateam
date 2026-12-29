import { useMemo, useState } from "react";
import { ChevronRightIcon } from "@/icons";
import { TokenMeter, TokenBreakdown, TokenOrbit, WingedGem } from "./token-meter";
import { TurnContextPanel } from "./turn-context-panel";
import { contextTurns } from "../model/turn-context";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import dayjs from "dayjs";
import {
  apiPaths,
  type AgentMemberDto,
  type ConversationActivityListResponse,
} from "@ateam/shared";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useInterest } from "@/features/realtime/interest-registry";
import { wsConversationSideScope } from "@/features/realtime/conversation-scope";
import type { ActivityEvent } from "../model/activity-presentation";
import {
  measuredTurns,
  summarizeTurns,
  teamTurnKey,
  mergeTurns,
  type TeamFeed,
  type MeasuredTurn,
} from "../model/token-usage";

const number = new Intl.NumberFormat();
const format = (value: number) => number.format(value);

function TurnList({
  turns,
  members,
  onInspect,
}: {
  turns: MeasuredTurn[];
  members?: AgentMemberDto[];
  onInspect?: (id: number) => void;
}) {
  const total = summarizeTurns(turns);
  if (!turns.length) return <p>{t("agents.noTurnUsage")}</p>;
  const agents = new Map(members?.map((m) => [m.agent_id, m.display_name || m.name]));
  // Newest first: keep the more recent turn on ties.
  let peak = 0;
  let peakTurn: MeasuredTurn | undefined;
  for (const turn of turns) {
    if (!turn.usage) continue;
    const tokens = turn.usage.input_tokens + turn.usage.output_tokens;
    if (tokens > peak) {
      peak = tokens;
      peakTurn = turn;
    }
  }
  const peakLabel = peakTurn && total.measured > 1 && (
    <>
      <span>{t("agents.usagePeak")}</span>
      <b>{format(peak)}</b>
      <time>{dayjs(peakTurn.at).format("MM-DD HH:mm:ss")}</time>
    </>
  );
  return (
    <div className="turn-list">
      <TokenMeter
        title={t("agents.usageCoverage", { measured: total.measured, turns: total.turns })}
        input={total.input}
        output={total.output}
        missing={total.measured ? undefined : t("agents.usageMissing")}
      >
        {peakLabel &&
          (onInspect && peakTurn?.agentId ? (
            <button
              type="button"
              className="turn-peak"
              title={t("agents.turnContext")}
              onClick={() => onInspect(peakTurn.id)}
            >
              {peakLabel}
              <ChevronRightIcon className="size-3.5" />
            </button>
          ) : (
            <div className="turn-peak">{peakLabel}</div>
          ))}
      </TokenMeter>
      <div className="turn-list-caption">
        <span>{members ? t("agents.teamUsageRange") : t("agents.loadedTurns")}</span>
        {peak > 0 && <span>{t("agents.usageScale")}</span>}
      </div>
      <ol>
        {turns.map(({ id, at, agentId, usage }) => {
          const detail = (
            <>
              <div className="turn-list-line">
                <span>
                  {agentId && agents.get(agentId)} {dayjs(at).format("MM-DD HH:mm:ss")}
                </span>
                <b>
                  {usage
                    ? format(usage.input_tokens + usage.output_tokens)
                    : t("agents.usageMissing")}
                </b>
                {onInspect && agentId && <ChevronRightIcon className="size-3.5" />}
              </div>
              {usage && (
                <>
                  {peak > 0 && (
                    <div className="turn-list-bar" aria-hidden="true">
                      <i style={{ width: (100 * usage.input_tokens) / peak + "%" }} />
                      <i style={{ width: (100 * usage.output_tokens) / peak + "%" }} />
                    </div>
                  )}
                  <div className="turn-list-amounts">
                    <span>
                      {t("agents.inputTokens")} {format(usage.input_tokens)}
                    </span>
                    <span>
                      {t("agents.outputTokens")} {format(usage.output_tokens)}
                    </span>
                    <span>{usage.model ?? usage.source}</span>
                  </div>
                  <TokenBreakdown usage={usage} />
                </>
              )}
            </>
          );
          return (
            <li key={id}>
              {onInspect && agentId ? (
                <button type="button" title={t("agents.turnContext")} onClick={() => onInspect(id)}>
                  {detail}
                </button>
              ) : (
                <div>{detail}</div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function AgentTurnUsage({
  events,
  loadEarlier,
  loadingEarlier,
}: {
  events: readonly ActivityEvent[];
  loadEarlier?: () => Promise<void>;
  loadingEarlier?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<"latest" | number | null>(null);
  const turns = useMemo(() => measuredTurns(events), [events]);
  const choices = useMemo(() => contextTurns(events, turns), [events, turns]);
  if (!turns.length && !choices.length) return null;
  const latest = turns[0]?.usage;
  return (
    <div className="turn-context-access">
      <div className="turn-context-actions">
        {turns.length > 0 && (
          <button
            type="button"
            className="turn-summary"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {latest ? (
              <TokenOrbit input={latest.input_tokens} output={latest.output_tokens} />
            ) : (
              <WingedGem />
            )}
            <span>
              {t(choices[0]?.pending ? "agents.lastCompleteTokens" : "agents.lastTurnTokens")}
              <strong>
                {latest
                  ? format(latest.input_tokens + latest.output_tokens)
                  : t("agents.usageMissing")}
              </strong>
            </span>
            <ChevronRightIcon className="size-3.5" />
          </button>
        )}
        {choices.length > 0 && (
          <TurnContextPanel
            turns={choices}
            loadEarlier={loadEarlier}
            loadingEarlier={loadingEarlier}
            selected={selected}
            onSelect={setSelected}
          />
        )}
      </div>
      {open && <TurnList turns={turns} onInspect={setSelected} />}
    </div>
  );
}

// Read only on demand, through the same authorized activity route as the
// timeline. Abort on close and do not cache other members' raw activity.
export async function readTeamTurns(channelId: string, ids: string[], signal: AbortSignal) {
  const events: ActivityEvent[] = [];
  for (const id of ids) {
    let before: number | null = null;
    do {
      const path = apiPaths.conversationAgentActivity(channelId, id);
      const cursor: string = before === null ? "" : "&before_id=" + before;
      const page: ConversationActivityListResponse = await api(
        path + "?turns_only=true&limit=200" + cursor,
        { signal },
      );
      if (
        page.events.some(
          (e) => e.kind !== "turn_end" || e.agent_id !== id || e.conversation_id !== channelId,
        ) ||
        (page.next_before_id !== null && before !== null && page.next_before_id >= before)
      ) {
        throw new Error("Unexpected activity page");
      }
      events.push(...page.events);
      before = page.next_before_id;
    } while (before !== null);
  }
  return measuredTurns(events);
}

function TeamRows({ channelId, members }: { channelId: string; members: AgentMemberDto[] }) {
  const ids = members.map((m) => m.agent_id).sort();
  const key = teamTurnKey(channelId, ids);
  const qc = useQueryClient();
  useInterest(wsConversationSideScope(channelId));
  const query = useQuery<TeamFeed>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const latest = qc.getQueryData<TeamFeed>(key)?.turns[0]?.id ?? 0;
      const snapshot = await readTeamTurns(channelId, ids, signal);
      const live = qc.getQueryData<TeamFeed>(key)?.turns.filter((t) => t.id > latest) ?? [];
      return { ready: true, turns: mergeTurns(snapshot, live) };
    },
    gcTime: 0,
    retry: false,
  });
  if (query.isError) return <p>{t("agents.couldntLoadActivity")}</p>;
  if (!query.data?.ready) return <p>{t("agents.loading")}</p>;
  return <TurnList turns={query.data.turns} members={members} />;
}

export function TeamTurnUsage({
  channelId,
  members,
}: {
  channelId: string;
  members: AgentMemberDto[];
}) {
  const [open, setOpen] = useState(false);
  if (!members.length) return null;
  return (
    <details
      className="turn-context-access turn-team"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="turn-summary">
        <WingedGem /> <span>{t("agents.teamTurnUsage")}</span>{" "}
        <ChevronRightIcon className="size-3.5" />
      </summary>
      {open && <TeamRows channelId={channelId} members={members} />}
    </details>
  );
}
