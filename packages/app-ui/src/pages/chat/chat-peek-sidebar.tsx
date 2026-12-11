import type { ReactNode } from "react";
import type { ChatShellModel } from "@/features/conversation-shell/conversation-shell-models";
import { ChatBrowseSidebar } from "./chat-browse-sidebar";
import { useWorkspaceActions } from "./use-workspace-actions";
import { WorkspaceActionDialogs } from "./workspace-action-dialogs";

export function ChatPeekSidebar({
  model,
  activeWorkspaceId,
  navigationActions,
}: {
  model: ChatShellModel;
  activeWorkspaceId: string | null;
  navigationActions?: ReactNode;
}): JSX.Element {
  const actions = useWorkspaceActions(model.workspaces, model.selectedWorkspaceId);

  return (
    <>
      <ChatBrowseSidebar
        model={model}
        actions={actions}
        embedded
        activeWorkspaceId={activeWorkspaceId}
        navigationActions={navigationActions}
      />
      <WorkspaceActionDialogs actions={actions} />
    </>
  );
}
