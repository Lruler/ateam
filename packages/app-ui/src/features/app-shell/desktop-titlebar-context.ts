import type { ConversationShellModel } from "@/features/conversation-shell/conversation-shell-models";
import type { PrimaryPaneProps } from "@/features/conversation-shell/pane-render-models";
import { isAgentSpace } from "@/features/workspaces/workspace-ownership";
import { agentHomeConversationTitle } from "@/features/workspaces/workspace-name";
import {
  resolveSettingsSection,
  settingsSectionTitle,
} from "@/features/settings/model/settings-section";
import type { ProjectStudio } from "@/navigation/project-studio";
import { t } from "@/lib/i18n";
import { matchPath } from "react-router-dom";
import { routePatterns } from "@/router";

export interface DesktopTitlebarContext {
  title: string;
  scope?: string;
}

type TitlebarConversation = Pick<
  NonNullable<PrimaryPaneProps["conversation"]>,
  "id" | "title" | "workspace_id" | "roster_policy" | "visibility"
>;

interface TitlebarReadModel {
  chat: Pick<ConversationShellModel["chat"], "route" | "agentsById" | "workspaces">;
  panes: {
    primary:
      | { kind: "draft" }
      | { kind: "conversation"; props: { conversation: TitlebarConversation | null } };
  };
}

export function desktopTitlebarContext(
  shell: TitlebarReadModel,
  studio: Pick<ProjectStudio, "project" | "projects" | "review" | "automation"> & {
    projectCatalog?: ProjectStudio["projects"];
  },
  pathname: string,
  search: string,
  draftLabel?: string,
): DesktopTitlebarContext {
  const { route, agentsById, workspaces } = shell.chat;
  const projectName = (id: string | null | undefined) =>
    studio.projectCatalog?.find((project) => project.id === id)?.name ??
    studio.projects.find((project) => project.id === id)?.name ??
    workspaces.find((project) => project.id === id)?.name;
  const { section } = route;

  if (section === "settings") {
    return { scope: t("ui.settings"), title: settingsSectionTitle(resolveSettingsSection(search)) };
  }
  if (section === "tasks") {
    const params = new URLSearchParams(search);
    const direct = params.get("direct");
    return {
      scope: projectName(params.get("project")),
      title: t(
        direct
          ? "taskPage.conversationTasks"
          : params.get("project")
            ? "ui.tasks"
            : "taskPage.myTasks",
      ),
    };
  }
  if (section === "members") {
    const agent = route.agentId ? agentsById.get(route.agentId) : undefined;
    if (agent) return { scope: t("ui.agents"), title: agent.display_name || agent.name };
    if (route.memberScope) {
      return {
        scope: route.memberScope.kind === "project" ? projectName(route.memberScope.id) : undefined,
        title: t("ui.members"),
      };
    }
    return { title: route.userId ? t("ui.members") : t("ui.agents") };
  }
  if (section === "projects") {
    const projectId = matchPath(routePatterns.project, pathname)?.params.projectId;
    const project = projectId ? projectName(projectId) : undefined;
    return project
      ? { scope: t("ui.section.projects"), title: project }
      : { title: t("ui.section.projects") };
  }
  if (section === "work") {
    return {
      scope: projectName(studio.project),
      title: t(
        studio.automation
          ? "teamWork.rules"
          : studio.review
            ? "teamWork.review"
            : "teamWork.execution",
      ),
    };
  }
  if (section === "chat" || section === "activity") {
    if (route.chatView === "home") return { title: t("chat.home") };
    if (route.chatView === "search") return { title: t("common.search") };
    if (route.chatView === "saved") return { title: t("chat.saved") };
    if (route.chatView === "archived") return { title: t("ui.archived") };

    const primary = shell.panes.primary;
    const conversation = primary.kind === "conversation" ? primary.props.conversation : null;
    if (conversation && conversation.id === route.channelId) {
      const workspace = workspaces.find((entry) => entry.id === conversation.workspace_id);
      if (
        workspace &&
        isAgentSpace(workspace) &&
        conversation.roster_policy === "fixed" &&
        conversation.visibility !== "public"
      ) {
        const agent = workspace.owner_agent_id
          ? agentsById.get(workspace.owner_agent_id)
          : undefined;
        return {
          scope: t("chat.privateChats"),
          title: agentHomeConversationTitle(workspace.name, conversation.title, agent),
        };
      }
      return {
        scope: workspace?.name ?? (route.directConversationId ? t("chat.privateChats") : undefined),
        title: conversation.title,
      };
    }
    if (route.directDraftTarget && draftLabel)
      return { scope: t("chat.privateChats"), title: draftLabel };
    if (route.directDraftTarget?.kind === "agent") {
      const agent = agentsById.get(route.directDraftTarget.id);
      if (agent) return { scope: t("chat.privateChats"), title: agent.display_name || agent.name };
    }
    if (route.directConversationId || route.directDraftTarget)
      return { title: t("chat.privateChats") };
    const workspace = projectName(route.workspaceId);
    if (section === "chat" && workspace) return { title: workspace };
  }
  return { title: t(`ui.section.${section}`) };
}
