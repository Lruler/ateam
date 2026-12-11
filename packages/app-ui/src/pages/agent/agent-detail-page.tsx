import { AgentView } from "@/features/agents/components/agent-view";
import { HumanView } from "@/features/profile/human-view";
import { DirectoryPlaceholder } from "@/components/layout/directory-shell";
import { t } from "@/lib/i18n";
import { useLocation } from "react-router-dom";

export interface AgentNavigation {
  onMessageAgent: (agentId: string) => void;
  onOpenConversation: (conversationId: string, workspaceId: string | null) => void;
}

export function AgentDetailPage({
  agentId,
  userId,
  onExit,
  onMessageAgent,
  onOpenConversation,
}: AgentNavigation & {
  agentId: string | null;
  userId: string | null;
  onExit: () => void;
}): JSX.Element {
  const location = useLocation();
  const explicitActivity = new URLSearchParams(location.search).get("view") === "activity";
  if (userId) {
    return <HumanView key={userId} userId={userId} onUnreachable={onExit} />;
  }

  if (agentId) {
    return (
      <AgentView
        key={agentId}
        activityRequest={explicitActivity ? location.key : undefined}
        agentId={agentId}
        onDeleted={onExit}
        onMessageAgent={onMessageAgent}
        onOpenChat={(target) => onOpenConversation(target.conversationId, target.workspaceId)}
      />
    );
  }

  return <DirectoryPlaceholder>{t("agentPage.selectAnAgentTo")}</DirectoryPlaceholder>;
}
