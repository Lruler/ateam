import { apiPaths, type ConversationMessagesDto } from "@silverhand/shared";
import { api } from "@/lib/api";
import type { MessagesPageParam } from "./message-cache-core";

// Includes around-message priming through its cache commit, which runs outside
// React Query. Recovery must wait for those old reads before patching a row.
const pendingReads = new Map<string, Set<Promise<void>>>();

export function beginMessageWindowRead(conversationId: string): () => void {
  const pending = pendingReads.get(conversationId) ?? new Set<Promise<void>>();
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  pending.add(promise);
  pendingReads.set(conversationId, pending);
  return () => {
    pending.delete(promise);
    if (pending.size === 0) pendingReads.delete(conversationId);
    finish();
  };
}

export function pendingMessageWindowReads(conversationId: string): Promise<void>[] {
  return [...(pendingReads.get(conversationId) ?? [])];
}

/** Build a single messages-window page request URL.
 *
 *  Cursor params are mutually exclusive on the wire (the route 400s
 *  on 2+) — this helper enforces it locally too by treating
 *  `MessagesPageParam` as the union it is. `aroundMessageId` is its
 *  own caller-driven mode used by `usePrimeConversationMessages`,
 *  not by the page-walk path. `signal` is plumbed straight through
 *  to `api()` so callers can abort the in-flight fetch. */
export async function fetchMessagesWindow(opts: {
  conversationId: string;
  pageParam?: MessagesPageParam;
  aroundMessageId?: string;
  /** When set, fetch the reply cluster rooted at this message id
   *  (`?thread_root_id=`) instead of the conversation's main stream.
   *  Channel route only — threads have no nested clusters. */
  threadRootId?: string;
  limit: number;
  signal?: AbortSignal;
}): Promise<ConversationMessagesDto> {
  const params = new URLSearchParams({ limit: String(opts.limit) });
  if (opts.aroundMessageId !== undefined) {
    params.set("around_message_id", opts.aroundMessageId);
  } else if (opts.pageParam) {
    if (opts.pageParam.kind === "before") {
      params.set("before_seq", String(opts.pageParam.seq));
    } else {
      params.set("after_seq", String(opts.pageParam.seq));
    }
  }
  if (opts.threadRootId !== undefined) {
    params.set("thread_root_id", opts.threadRootId);
  }
  const path = apiPaths.channelMessages(opts.conversationId);
  const finish = beginMessageWindowRead(opts.conversationId);
  try {
    return await api<ConversationMessagesDto>(`${path}?${params.toString()}`, {
      signal: opts.signal,
    });
  } finally {
    finish();
  }
}
