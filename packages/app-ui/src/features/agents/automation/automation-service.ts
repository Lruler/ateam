import { invalidateAutomationLibraries } from "@/features/agents/hooks/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgentDto } from "@ateam/shared";
import { api } from "@/lib/api";
import { getCurrentUserId } from "@/features/session/current-user";
import { localeTag } from "@/lib/i18n";
import type { Command, Result } from "./automation-model";

export type Room = { id: string; title: string };
export type Team = {
  agents: AgentDto[];
  rooms: Room[];
  avatars: ReadonlyMap<string, string | null>;
  viewer: string;
};
export const agentName = (a: AgentDto) => a.display_name || a.name;
export const ruleTime = (ms: number) =>
  new Date(ms).toLocaleString(localeTag, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export const callRule = (agent: string, command: Command, signal?: AbortSignal) =>
  api<Result>(`/api/agents/${encodeURIComponent(agent)}/automations`, {
    method: "POST",
    signal,
    body: JSON.stringify(command),
  });
export function useRuleWrite(viewer: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ agent, command }: { agent: string; command: Command }) => {
      if (viewer !== getCurrentUserId()) throw new Error("viewer changed");
      return callRule(agent, command);
    },
    retry: false,
    onSuccess: (_, { agent, command }) => {
      if (("preview" in command && command.preview) || viewer !== getCurrentUserId()) return;
      void qc.invalidateQueries({ queryKey: ["agents", agent, "schedules"] });
      void qc.invalidateQueries({ queryKey: ["agents", agent, "bot-index"] });
      void invalidateAutomationLibraries(qc);
    },
  });
}
