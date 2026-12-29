import {
  TurnTokenUsageSchema,
  type ConversationActivityEvent,
  type TurnTokenUsage,
} from "@ateam/shared";
import type { QueryClient } from "@tanstack/react-query";
import type { ActivityEvent } from "./activity-presentation";

export type MeasuredTurn = {
  id: number;
  at: number;
  agentId: string | null;
  usage?: TurnTokenUsage;
};

// A live WS event and an overlapping REST page can represent the same turn.
// Deduplicate using the durable activity id, not the time or message count.
export function measuredTurns(events: readonly ActivityEvent[]): MeasuredTurn[] {
  const byId = new Map<number, MeasuredTurn>();
  for (const event of events) {
    if (event.kind !== "turn_end") continue;
    const usage = TurnTokenUsageSchema.safeParse(event.payload?.usage);
    byId.set(event.id, {
      id: event.id,
      at: event.created_at,
      agentId: event.agent_id,
      usage: usage.success ? usage.data : undefined,
    });
  }
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

export function summarizeTurns(turns: readonly MeasuredTurn[]) {
  let input = 0;
  let output = 0;
  let measured = 0;
  for (const { usage } of turns) {
    if (!usage) continue;
    input += usage.input_tokens;
    output += usage.output_tokens;
    measured += 1;
  }
  return { input, output, total: input + output, measured, turns: turns.length };
}

// Use the activity prefix so the existing side-scope snapshot recovery also
// refreshes the open team panel. A roster change gets a separate query.
const teamPrefix = (channelId: string) =>
  ["conversations", channelId, "agent-activity", "turn-usage"] as const;
export const teamTurnKey = (channelId: string, ids: string[]) =>
  [...teamPrefix(channelId), ids] as const;
export type TeamFeed = { ready: boolean; turns: MeasuredTurn[] };

export function mergeTurns(snapshot: MeasuredTurn[], live: MeasuredTurn[]): MeasuredTurn[] {
  const byId = new Map(snapshot.map((turn) => [turn.id, turn]));
  for (const turn of live) if (!byId.has(turn.id)) byId.set(turn.id, turn);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

// Keep only counts. Never open a new reader or expose a partial total while
// the first authorized REST snapshot is in flight.
export function appendTeamTurn(qc: QueryClient, channelId: string, row: ConversationActivityEvent) {
  if (row.kind !== "turn_end" || row.conversation_id !== channelId || !row.agent_id) return;
  qc.setQueriesData<TeamFeed>(
    {
      queryKey: teamPrefix(channelId),
      predicate: (query) => {
        const ids = query.queryKey[4];
        return query.getObserversCount() > 0 && Array.isArray(ids) && ids.includes(row.agent_id);
      },
    },
    (previous) => ({
      ready: previous?.ready ?? false,
      turns: mergeTurns(previous?.turns ?? [], measuredTurns([row])),
    }),
  );
}
