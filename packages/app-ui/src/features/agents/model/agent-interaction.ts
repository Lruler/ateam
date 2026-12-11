import type {
  AgentDto,
  AgentRuntimeSeatDto,
  AgentRuntimeStateDto,
} from "@silverhand/shared";

/** Only viewer-readable, open workspace channels are valid navigation targets. */
export function agentChannelTargets(state: AgentRuntimeStateDto | undefined) {
  return (
    state?.visible_participations.filter(
      (row) =>
        row.closed_at === null &&
        row.conversation_placement_kind === "workspace" &&
        row.workspace_id !== null,
    ) ?? []
  );
}

export function agentSeatForConversation(
  scope: AgentDto["session_scope"],
  state: AgentRuntimeStateDto | undefined,
  conversationId: string,
) {
  return state?.seats.find((seat) =>
    scope === "agent"
      ? seat.scope.kind === "agent"
      : seat.scope.kind === "conversation" && seat.scope.conversation_id === conversationId,
  );
}

export function agentRunAction(seat: AgentRuntimeSeatDto | undefined) {
  if (seat?.status === "active" || seat?.status === "starting") return "stop" as const;
  if (seat?.status === "crashed") return "retry" as const;
  return seat?.cli_session_id ? ("resume" as const) : ("start" as const);
}

