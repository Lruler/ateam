import { apiPaths, TurnContextSchema, type TurnContext } from "@ateam/shared";
import { api } from "@/lib/api";
import type { ActivityEvent } from "./activity-presentation";
import { measuredTurns, type MeasuredTurn } from "./token-usage";

export const turnContextKey = ["turn-context"] as const;

export type ContextTurn = MeasuredTurn & {
  agentId: string;
  conversationId?: string;
  pending: boolean;
};

// A feed is scoped to a single agent runtime. Only the conversation feed
// includes a room id. Never substitute the room currently open in the UI.
export function contextTurns(
  events: readonly ActivityEvent[],
  completed = measuredTurns(events),
): ContextTurn[] {
  const byId = new Map<number, ActivityEvent>();
  let tail: ActivityEvent | undefined;
  let lastOutput: ActivityEvent | undefined;
  for (const event of events) {
    if (!event.agent_id) continue;
    if (event.kind === "turn_end") byId.set(event.id, event);
    // Ignore streamed text and thoughts: they change neither the receipt
    // projection nor the accounting, and must not trigger extra reads.
    if (event.id <= (completed[0]?.id ?? 0) || event.id <= (tail?.id ?? 0)) continue;
    // An output advances an existing turn, but a late/orphan result after
    // turn_end must not open an empty new turn. Feed pages can arrive out of order.
    if (event.kind === "tool_output" && event.id > (lastOutput?.id ?? 0)) lastOutput = event;
    if (
      event.kind === "message_received" ||
      event.kind === "tool_call" ||
      event.kind === "compaction_finished" ||
      event.kind === "parsed_event_dropped"
    ) {
      tail = event;
    }
  }
  if (tail && lastOutput && lastOutput.id > tail.id) tail = lastOutput;
  const choices: ContextTurn[] = [];
  if (tail?.agent_id) {
    choices.push({
      id: tail.id,
      at: tail.created_at,
      agentId: tail.agent_id,
      conversationId: "conversation_id" in tail ? tail.conversation_id : undefined,
      pending: true,
    });
  }
  for (const turn of completed) {
    const event = byId.get(turn.id);
    if (!event || !turn.agentId) continue;
    choices.push({
      ...turn,
      agentId: turn.agentId,
      conversationId: "conversation_id" in event ? event.conversation_id : undefined,
      pending: false,
    });
  }
  return choices;
}

export async function readTurnContext(
  turn: ContextTurn,
  signal: AbortSignal,
): Promise<TurnContext> {
  const path = apiPaths.agentTurnContext(turn.agentId, turn.id, turn.conversationId);
  const data = TurnContextSchema.parse(await api(path, { signal }));
  if (
    data.agent_id !== turn.agentId ||
    data.anchor !== turn.id ||
    data.scope !== (turn.conversationId ? "conversation" : "agent") ||
    data.complete === turn.pending
  ) {
    throw new Error("Unexpected turn context");
  }
  return data;
}
