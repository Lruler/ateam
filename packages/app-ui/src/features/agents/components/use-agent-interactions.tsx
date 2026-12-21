import { useState } from "react";
import type { AgentDto, AgentRuntimeStateDto } from "@ateam/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChannelIcon } from "@/components/channel-icon";
import { MessageIcon, PlayIcon, PowerIcon, type IconComponent } from "@/icons";
import { useStartAgent, useStopAgent } from "@/features/channels/hooks";
import { useNav } from "@/router";
import { findAgentDirectPair, useDirectPairs } from "@/features/direct-pairs/hooks";
import { isBackendUnreachable, isUpdateRequired, useViewerUser } from "@/features/session/hooks";
import { canCreateAgentHomeConversation } from "@/features/workspaces/workspace-ownership";
import { t } from "@/lib/i18n";
import { useAgentHomeChat } from "../hooks/use-agent-home-chat";
import { useAgentAvailability } from "../hooks/hooks";
import { canEditAgentProfile } from "../model/permissions";
import { canControlDirectAgent } from "../model/direct-agent-control";
import {
  agentChannelTargets,
  agentRunAction,
  agentSeatForConversation,
} from "../model/agent-interaction";

export interface AgentHeaderCommand {
  id: string;
  label: string;
  title: string;
  Icon: IconComponent;
  run: () => void;
  disabled?: boolean;
}

const runLabel = (action: ReturnType<typeof agentRunAction>) =>
  ({
    start: t("agents.start"),
    resume: t("agents.resumeRun"),
    retry: t("agents.retryRun"),
    stop: t("agents.stopRun"),
  })[action];

export function useAgentInteractions({
  agent,
  runtimeState,
  contextConversationId,
  onMessageAgent,
  onOpenChat,
}: {
  agent: AgentDto;
  runtimeState: AgentRuntimeStateDto | undefined;
  contextConversationId?: string | null;
  onMessageAgent?: (agentId: string) => void;
  onOpenChat?: (target: { conversationId: string; workspaceId: string | null }) => void;
}) {
  const nav = useNav();
  const [picker, setPicker] = useState<"message" | "runtime" | null>(null);
  const { data: viewer } = useViewerUser();
  const principal =
    viewer && !isBackendUnreachable(viewer) && !isUpdateRequired(viewer) ? viewer : undefined;
  const canManage = canEditAgentProfile(principal, agent);
  const availability = useAgentAvailability(agent.id);
  const channels = agentChannelTargets(runtimeState);
  const pairs = useDirectPairs();
  const direct = findAgentDirectPair(pairs, agent.id);
  const {
    chat: homeChat,
    pending: homePending,
    home: homeWorkspace,
  } = useAgentHomeChat(agent.session_scope === "conversation" ? agent.id : null);
  const viewerId = principal && "id" in principal ? principal.id : null;
  const writableHome =
    homeWorkspace && canCreateAgentHomeConversation(homeWorkspace, viewerId)
      ? homeWorkspace
      : undefined;
  const pair = pairs.find((item) => canControlDirectAgent(principal, agent, item));
  const preferred =
    channels.find((channel) => channel.conversation_id === contextConversationId) ??
    (channels.length === 1 ? channels[0] : undefined);
  const runtimeTarget =
    agent.session_scope === "agent"
      ? (pair?.conversation_id ?? channels[0]?.conversation_id)
      : preferred?.conversation_id;
  const start = useStartAgent(runtimeTarget ?? null);
  const stop = useStopAgent(runtimeTarget ?? null);
  const runAction = agentRunAction(
    agentSeatForConversation(agent.session_scope, runtimeState, runtimeTarget ?? ""),
  );
  const pending = start.isPending || stop.isPending;
  const runtimeReady = runtimeState !== undefined && availability === "online";
  const openChannel = (conversationId: string, workspaceId: string | null) => {
    setPicker(null);
    if (onOpenChat) onOpenChat({ conversationId, workspaceId });
    else if (workspaceId) nav.toChannel(workspaceId, conversationId);
    else nav.toDirect(conversationId);
  };
  const commands: AgentHeaderCommand[] = [];
  if (homeChat) {
    commands.push({
      id: "message",
      label: t("agents.sendDirectMessage"),
      title: t("agents.openAgentPrivateChat", { name: agent.display_name || agent.name }),
      Icon: MessageIcon,
      run: () => openChannel(homeChat.conversationId, homeChat.workspaceId),
    });
  } else if (agent.session_scope === "agent" || (direct && !direct.read_only)) {
    commands.push({
      id: "message",
      label: t("agents.sendDirectMessage"),
      title: t("agents.messageAgent", { name: agent.display_name || agent.name }),
      Icon: MessageIcon,
      run: () => {
        if (direct && !direct.read_only) nav.toDirect(direct.conversation_id);
        else if (onMessageAgent) onMessageAgent(agent.id);
        else nav.toDirectDraft({ kind: "agent", id: agent.id });
      },
    });
  } else if (!homePending) {
    commands.push({
      id: "message",
      label: t("agents.openChannel"),
      title: !runtimeState
        ? t("agents.loading")
        : channels.length
          ? t("agents.channelScopedMessage")
          : t("agents.notInAnyChannel"),
      Icon: MessageIcon,
      disabled: channels.length === 0,
      run: () => {
        if (preferred) openChannel(preferred.conversation_id, preferred.workspace_id);
        else setPicker("message");
      },
    });
  }
  if (canManage) {
    const needsPicker = !runtimeTarget;
    commands.push({
      id: "runtime",
      label: needsPicker ? t("agents.manageRun") : runLabel(runAction),
      title: !runtimeState
        ? t("agents.loading")
        : availability === "offline"
          ? t("agents.runtimeHostOffline")
          : t("agents.runtimeControlHint"),
      Icon: !needsPicker && runAction === "stop" ? PowerIcon : PlayIcon,
      disabled: pending || !runtimeReady || (needsPicker && !channels.length),
      run: () => {
        if (needsPicker) {
          setPicker("runtime");
        } else if (runtimeReady && !pending) {
          if (runAction === "stop") stop.mutate({ agentId: agent.id });
          else start.mutate(agent.id);
        }
      },
    });
  }

  const dialog =
    picker === null ? null : (
      <Dialog open onOpenChange={(open) => !open && setPicker(null)}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>
              {picker === "runtime" ? t("agents.manageRun") : t("agents.openChannel")}
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[55vh] space-y-2 overflow-y-auto">
            {channels.map((channel) => (
              <div
                key={channel.conversation_id}
                className="flex items-center gap-2 rounded-(--control-radius) border border-border p-2"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-(--control-radius) p-1 text-left focus-outline"
                  onClick={() => openChannel(channel.conversation_id, channel.workspace_id)}
                >
                  <ChannelIcon variant="utility" density="sm" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm">{channel.channel_title}</span>
                    <span className="block truncate text-xs text-text-muted">
                      {channel.workspace_name}
                    </span>
                  </span>
                </button>
                {picker === "runtime" && (
                  <ConversationRunControl
                    agent={agent}
                    conversationId={channel.conversation_id}
                    state={runtimeState}
                    ready={runtimeReady && canManage}
                  />
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    );
  return { commands, canManage, dialog, homeWorkspace: writableHome, openChannel };
}

function ConversationRunControl({
  agent,
  conversationId,
  state,
  ready,
}: {
  agent: AgentDto;
  conversationId: string;
  state: AgentRuntimeStateDto | undefined;
  ready: boolean;
}) {
  const start = useStartAgent(conversationId);
  const stop = useStopAgent(conversationId);
  const action = agentRunAction(
    agentSeatForConversation(agent.session_scope, state, conversationId),
  );
  return (
    <Button
      size="sm"
      variant={action === "stop" ? "outline" : "default"}
      disabled={!ready || start.isPending || stop.isPending}
      onClick={() => {
        if (action === "stop") stop.mutate({ agentId: agent.id });
        else start.mutate(agent.id);
      }}
    >
      {action === "stop" ? <PowerIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
      {runLabel(action)}
    </Button>
  );
}
