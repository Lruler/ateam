import { useNav, useRouteState } from "@/router";
import type { DirectoryLifecycle } from "@/components/layout/directory-shell";
import { SectionLayer } from "@/components/layout/section-layer";
import { AgentDirectory } from "./agent-directory";
import { AgentDetailPage, type AgentNavigation } from "./agent-detail-page";

export function AgentShell({
  mounted,
  visible,
  onMessageAgent,
  onOpenConversation,
}: DirectoryLifecycle & AgentNavigation): JSX.Element | null {
  const route = useRouteState();
  const nav = useNav();
  if (!mounted) return null;

  return (
    <SectionLayer visible={visible}>
      {route.agentId || route.userId ? (
        <AgentDetailPage
          agentId={route.agentId}
          userId={route.userId}
          onExit={() => nav.toMembers()}
          onMessageAgent={onMessageAgent}
          onOpenConversation={onOpenConversation}
        />
      ) : (
        <AgentDirectory
          visible={visible}
          onMessageAgent={onMessageAgent}
          onSelectAgent={(id) => nav.toMembers(id)}
        />
      )}
    </SectionLayer>
  );
}
