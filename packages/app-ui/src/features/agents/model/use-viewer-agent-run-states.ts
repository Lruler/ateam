import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  AgentRunStateSchema,
  AgentRunStatesDtoSchema,
  apiPaths,
  type AgentRunState,
  type AgentRunStatesDto,
} from "@ateam/shared";
import { api } from "@/lib/api";
import { channelWorkspaceOf } from "@/features/channels/channel-workspace-index";
import { isCurrentViewerScope, onWsFrame, subscribeViewerScope } from "@/lib/ws-client";
import { applyAgentRunState, reconcileAgentRunStateSnapshot } from "./agent-run-state-cache";

/** Run states of every conversation the viewer may see, keyed by conversation. */
export type ViewerRunStates = Map<string, AgentRunState[]>;

export const viewerAgentRunStatesKey = ["viewer-agent-run-states"] as const;

function groupByConversation(states: readonly AgentRunState[]): ViewerRunStates {
  const grouped: ViewerRunStates = new Map();
  for (const state of states) {
    const group = grouped.get(state.conversationId);
    if (group) group.push(state);
    else grouped.set(state.conversationId, [state]);
  }
  return grouped;
}

/**
 * The conversations with an agent working in them right now, for the sidebar's
 * row spinners. One viewer-scoped read plus the viewer's own `agent_activity`
 * mirror moves single rows between reads, so a sidebar of any size costs one
 * subscription. The shape follows `useConversationLatest`.
 */
export function useViewerAgentRunStates(): ReadonlySet<string> {
  const qc = useQueryClient();

  useEffect(() => {
    const sub = subscribeViewerScope();
    const unsub = onWsFrame((frame) => {
      if (frame.type === "snapshot_required") {
        if (isCurrentViewerScope(frame.scope)) {
          void qc.invalidateQueries({ queryKey: viewerAgentRunStatesKey });
        }
        return;
      }
      if (frame.type !== "event" || !isCurrentViewerScope(frame.scope)) return;
      if (frame.kind === "viewer_run_states_changed") {
        void qc.invalidateQueries({ queryKey: viewerAgentRunStatesKey });
        return;
      }
      if (frame.kind !== "agent_activity") return;

      const parsed = AgentRunStateSchema.safeParse(frame.payload);
      if (!parsed.success) return;
      const state = parsed.data;
      // Kept even before the first snapshot answers: that response reconciles
      // with whatever landed here, so an older snapshot cannot revive a run
      // that already ended.
      qc.setQueryData<ViewerRunStates>(viewerAgentRunStatesKey, (current) => {
        const next = new Map(current ?? []);
        const states = applyAgentRunState(next.get(state.conversationId), state);
        if (states.length) next.set(state.conversationId, states);
        else next.delete(state.conversationId);
        return next;
      });
    });

    return () => {
      sub.unsubscribe();
      unsub();
    };
  }, [qc]);

  const query = useQuery({
    queryKey: viewerAgentRunStatesKey,
    queryFn: async ({ signal }) => {
      const requestedAt = Date.now();
      const res = await api<AgentRunStatesDto>(apiPaths.agentRunStates, { signal });
      const snapshot = groupByConversation(AgentRunStatesDtoSchema.parse(res).states);
      const previous = qc.getQueryData<ViewerRunStates>(viewerAgentRunStatesKey);
      if (!previous) return snapshot;

      const merged: ViewerRunStates = new Map();
      for (const conversationId of new Set([...snapshot.keys(), ...previous.keys()])) {
        const states = reconcileAgentRunStateSnapshot(
          previous.get(conversationId),
          snapshot.get(conversationId) ?? [],
          requestedAt,
        );
        if (states.length) merged.set(conversationId, states);
      }
      return merged;
    },
    refetchOnMount: "always",
    staleTime: Infinity,
    retry: false,
  });

  return useMemo(() => {
    const running = new Set<string>();
    for (const [conversationId, states] of query.data ?? []) {
      if (states.some((state) => state.status !== "idle" && state.status !== "failed")) {
        running.add(conversationId);
      }
    }
    return running;
  }, [query.data]);
}

/** Drop one conversation's run states when the viewer stops being able to see
 *  it. The server's snapshot is admission-gated per conversation, so a refetch
 *  would return the map without this entry — the local delete is that shape. */
export function removeConversationFromViewerRunStates(
  qc: QueryClient,
  conversationId: string,
): void {
  const prev = qc.getQueryData<ViewerRunStates>(viewerAgentRunStatesKey);
  if (!prev?.has(conversationId)) return; // not loaded / no entry → no write
  const next = new Map(prev);
  next.delete(conversationId);
  qc.setQueryData<ViewerRunStates>(viewerAgentRunStatesKey, next);
}

/** Which channels of ONE workspace the run-state map still holds an entry for.
 *  The map carries no workspace axis, so attribution goes through the immutable
 *  identity index; an unbound id is skipped, not guessed at. */
export function viewerRunStatesHeldChannelIds(qc: QueryClient, workspaceId: string): string[] {
  const data = qc.getQueryData<ViewerRunStates>(viewerAgentRunStatesKey);
  if (!data) return [];
  return [...data.keys()].filter((cid) => channelWorkspaceOf(cid) === workspaceId);
}
