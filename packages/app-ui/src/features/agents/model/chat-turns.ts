import { apiPaths, ChatTurnPageSchema, type ChatTurnPage } from "@ateam/shared";
import type { TurnSelection } from "@/features/conversation-shell/turn-workspace";
import { api } from "@/lib/api";
import { turnContextKey, type ContextTurn } from "./turn-context";

export const chatTurnKey = (room: string) => [...turnContextKey, "room", room] as const;

export async function readChatTurns(
  room: string,
  signal: AbortSignal,
  before?: number,
  reply?: string,
) {
  const page = ChatTurnPageSchema.parse(
    await api(apiPaths.chatTurns(room, before, reply), { signal }),
  );
  if (
    page.conversation_id !== room ||
    (before && page.next_before_id && page.next_before_id >= before)
  ) {
    throw new Error("Unexpected conversation page");
  }
  return page;
}

export type ChatChoice = ContextTurn & { name: string; receipts: number[]; replies: string[] };

// Several receipts can share one terminal activity id, even across page
// boundaries. A reply without a durable association must not select "latest".
export function mergeChatTurns(pages: readonly ChatTurnPage[]): ChatChoice[] {
  const byAnchor = new Map<number, ChatChoice>();
  for (const page of pages) {
    for (const turn of page.turns) {
      const prev = byAnchor.get(turn.anchor);
      if (prev) {
        if (prev.agentId === turn.agent_id) {
          prev.receipts = [...new Set([...prev.receipts, ...turn.receipts])];
          prev.replies = [...new Set([...prev.replies, ...turn.replies])];
        }
        continue;
      }
      byAnchor.set(turn.anchor, {
        id: turn.anchor,
        at: turn.at,
        agentId: turn.agent_id,
        name: turn.name,
        conversationId: turn.shared ? undefined : page.conversation_id,
        pending: !turn.complete,
        usage: turn.usage ?? undefined,
        receipts: turn.receipts,
        replies: turn.replies,
      });
    }
  }
  return [...byAnchor.values()].sort((a, b) => b.id - a.id);
}

export function selectedTurn(turns: ChatChoice[], selection: TurnSelection) {
  if (selection === "latest") return turns[0];
  if (typeof selection === "number")
    return turns.find((t) => t.id === selection || t.receipts.includes(selection));
  return turns.find((t) => t.agentId === selection.agent && t.replies.includes(selection.reply));
}
