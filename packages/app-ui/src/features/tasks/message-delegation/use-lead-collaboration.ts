import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  apiPaths,
  conversationScope,
  MessageDelegationResultSchema,
  type MessageEventPayload,
  type TaskChangedEvent,
} from "@ateam/shared";
import { api } from "@/lib/api";
import { onWsFrame, subscribeWsScope } from "@/lib/ws-client";

export function leadCollaborationKey(channelId: string, messageId: string) {
  return ["message-delegations", channelId, messageId] as const;
}

/** The open graph owns live refresh. Chat entries and the thread share its query. */
export function useLeadCollaborationEvents(channelId: string, messageId: string) {
  const client = useQueryClient();
  useEffect(() => {
    const scope = conversationScope(channelId);
    const subscription = subscribeWsScope(scope);
    const unsubscribe = onWsFrame((frame) => {
      if ((frame.type !== "event" && frame.type !== "snapshot_required") || frame.scope !== scope)
        return;
      if (frame.type === "event") {
        if (frame.kind === "message") {
          const message = (frame.payload as MessageEventPayload | null)?.message;
          if (message?.id !== messageId && message?.thread_root_id !== messageId) return;
        } else if (frame.kind === "task_changed") {
          const task = frame.payload as TaskChangedEvent | null;
          if (task?.source_message_id !== messageId && task?.thread_root_id !== messageId) return;
        } else {
          return;
        }
      }
      void client.invalidateQueries({
        queryKey: leadCollaborationKey(channelId, messageId),
        exact: true,
      });
    });
    return () => {
      unsubscribe();
      subscription.unsubscribe();
    };
  }, [channelId, client, messageId]);
}

export function useLeadCollaboration(
  channelId: string,
  messageId: string,
  enabled = true,
  interval = 2500,
) {
  return useQuery({
    queryKey: leadCollaborationKey(channelId, messageId),
    queryFn: async ({ signal }) =>
      MessageDelegationResultSchema.parse(
        await api(apiPaths.messageDelegations(channelId, messageId), { signal }),
      ),
    enabled,
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (
        data?.lead?.status === "planning" ||
        data?.lead?.status === "awaiting_alignment" ||
        data?.assignments.some((row) => row.status !== "done" && row.status !== "closed")
      ) {
        return interval;
      }
      return false;
    },
  });
}
