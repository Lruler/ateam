import type { ConversationPanesModel } from "./pane-render-models";
import { PrimaryPaneContent } from "./primary-pane-content";
import { SecondaryPaneContent } from "./secondary-pane-content";
import type { ReactNode } from "react";
import type { InspectorChatTarget } from "@/features/local-preview/local-preview-inspector";

export type RoutedWorkspaceTab = {
  kind: "thread" | "conversation" | "task" | "agent" | "human" | "settings";
  target: string;
};

function routedTab(model: ConversationPanesModel["secondary"]): RoutedWorkspaceTab | null {
  switch (model.kind) {
    case "none":
      return null;
    case "thread":
      return { kind: model.kind, target: model.props.rootMessageId };
    case "task":
      return { kind: model.kind, target: model.props.taskId };
    case "agent":
      return { kind: model.kind, target: model.props.agentId };
    case "human":
      return { kind: model.kind, target: model.props.userId };
    case "settings":
      return { kind: model.kind, target: model.channelId };
    case "conversation": {
      const target =
        model.status === "resolved" ? model.props.conversation?.id : model.props.conversationId;
      return target ? { kind: model.kind, target } : null;
    }
  }
}

export function renderConversationPanes(model: ConversationPanesModel) {
  return {
    primary: <PrimaryPaneContent model={model.primary} />,
    secondary:
      model.secondary.kind === "none" ? null : <SecondaryPaneContent model={model.secondary} />,
    secondaryTab: routedTab(model.secondary),
  };
}

export type WorkspaceSurface = "routed" | "collaboration" | "summary" | "tools" | "hidden";
export type WorkspacePresentation = {
  surface: WorkspaceSurface;
  stacked: boolean;
  closeActive: () => boolean;
};

export type ConversationContent = Pick<
  ReturnType<typeof renderConversationPanes>,
  "primary" | "secondary"
> & {
  secondaryTab?: RoutedWorkspaceTab | null;
  workspace?: {
    scope: string;
    conversationId?: string;
    toggleRequest: number;
    onPresentation: (scope: string, presentation: WorkspacePresentation) => void;
    tools: { chatTarget: InspectorChatTarget | null } | null;
  };
};
