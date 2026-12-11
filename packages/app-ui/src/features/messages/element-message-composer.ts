import { createLogicalSend, type LogicalSend } from "@/features/channels/logical-send";
import { getCurrentUserId } from "@/features/session/current-user";

type Send = (prompt: string, appendix: string, attempt: LogicalSend) => Promise<void> | null;
const senders = new Map<string, Set<Send>>();
const attempts = new Map<string, { logical: LogicalSend; pending?: Promise<void> }>();

function trimFailedAttempts() {
  for (const [key, attempt] of attempts) {
    if (attempts.size <= 32) break;
    if (!attempt.pending) attempts.delete(key);
  }
}

export function registerElementSender(key: string, send: Send): () => void {
  const group = senders.get(key) ?? new Set<Send>();
  senders.set(key, group);
  group.add(send);
  return () => {
    group.delete(send);
    if (!group.size) senders.delete(key);
  };
}

export function sendElementMessage(
  key: string,
  documentKey: string,
  prompt: string,
  appendix: string,
): Promise<void> | null {
  const user = getCurrentUserId();
  if (!user) return null;
  // The dialog may disappear during navigation. Its logical send survives
  // so this same user can retry after an ambiguous transport failure.
  const identity = JSON.stringify([user, key, documentKey, prompt, appendix]);
  const attempt = attempts.get(identity) ?? { logical: createLogicalSend(key, null) };
  if (attempt.pending) return attempt.pending;
  for (const send of senders.get(key) ?? []) {
    const sent = send(prompt, appendix, attempt.logical);
    if (!sent) continue;
    attempt.pending = sent.then(
      () => {
        attempts.delete(identity);
      },
      (error: unknown) => {
        attempt.pending = undefined;
        trimFailedAttempts();
        throw error;
      },
    );
    attempts.set(identity, attempt);
    trimFailedAttempts();
    return attempt.pending;
  }
  return null;
}
