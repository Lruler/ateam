import type { ActivityItemDto } from "@silverhand/shared";

/** Ordinary conversation unread is handled by the conversation list. */
export function isChatReminder(item: Pick<ActivityItemDto, "kind" | "thread_root_id">): boolean {
  return item.kind !== "unread" || item.thread_root_id !== null;
}
