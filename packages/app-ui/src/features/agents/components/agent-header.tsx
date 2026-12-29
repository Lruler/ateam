import { ProfileHeaderContent } from "@/features/profile/profile-header-content";
import { useState } from "react";
import { ChatsIcon, DeleteIcon, EditIcon, MoreIcon } from "@/icons";
import {
  runtimeCliLabel,
  type AgentDto,
  type AgentPublicDto,
  type AgentRuntimeStateDto,
} from "@ateam/shared";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { Button } from "@/components/ui/button";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { iconMarkup, useNativeBar } from "@/components/layout/native-page-bar";
import { SidePanelHeader } from "@/components/layout/side-panel-header";
import { ProfileHeaderAction as HeaderAction } from "@/features/profile/profile-header-action";
import { useAgentPresence } from "../hooks/hooks";
import { isCurrentUserId } from "@/features/session/current-user";
import { useBotIndex } from "../automation/use-bot-index";
import { agentWorkStatus, PRESENCE_TONE_DOT } from "../model/presence-projection";
import { useAgentAvatarObjectUrl } from "../hooks/avatar-hooks";
import { DeleteAgentDialog } from "./delete-agent-dialog";
import { useAgentInteractions, type AgentHeaderCommand } from "./use-agent-interactions";
import { isPrivilegedAgent } from "../model/agent-read";
import { t } from "@/lib/i18n";
import { CreateChannelDialog } from "@/features/workspaces/create-channel-dialog";
import { workspaceCapabilities } from "@/features/workspaces/workspace-capabilities";
import { useLocalPreviewOverlay } from "@/features/local-preview/local-preview-context";

interface AgentHeaderProps {
  agent: AgentDto | AgentPublicDto;
  runtimeState: AgentRuntimeStateDto | undefined;
  onDeleted: () => void;
  onClose?: () => void;
  mode: "full" | "side";
  onMessageAgent?: (agentId: string) => void;
  onOpenChatAudit?: () => void;
  onOpenChat?: (target: { conversationId: string; workspaceId: string | null }) => void;
  contextConversationId?: string | null;
}

export function AgentHeader(props: AgentHeaderProps): JSX.Element {
  if (isPrivilegedAgent(props.agent)) {
    return <PrivilegedAgentHeader {...props} agent={props.agent} />;
  }
  return <AgentHeaderLayout agent={props.agent} mode={props.mode} onClose={props.onClose} />;
}

function PrivilegedAgentHeader({
  agent,
  runtimeState,
  onDeleted,
  onMessageAgent,
  onOpenChatAudit,
  onOpenChat,
  contextConversationId,
  onClose,
  mode,
}: AgentHeaderProps & { agent: AgentDto }): JSX.Element {
  const { signals } = useBotIndex([agent]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const { commands, canManage, dialog, homeWorkspace, openChannel } = useAgentInteractions({
    agent,
    runtimeState,
    contextConversationId,
    onMessageAgent,
    onOpenChat,
  });
  const privateSpace = mode === "full" && canManage ? homeWorkspace : undefined;
  const creating = Boolean(privateSpace && createOpen);
  useLocalPreviewOverlay(creating);
  if (privateSpace) {
    commands.push({
      id: "new-private-chat",
      label: t("chat.newAgentConversation"),
      title: t("chat.newAgentConversation"),
      Icon: EditIcon,
      run: () => setCreateOpen(true),
    });
  }
  if (onOpenChatAudit) {
    commands.push({
      id: "conversation-records",
      label: t("agents.conversationRecords"),
      title: t("agents.ownerOnlyReadOnly"),
      Icon: ChatsIcon,
      run: onOpenChatAudit,
    });
  }
  return (
    <>
      <AgentHeaderLayout
        agent={agent}
        mode={mode}
        onClose={onClose}
        seats={isCurrentUserId(agent.created_by_user_id) ? runtimeState?.seats : undefined}
        needsReply={signals.some((signal) => signal.kind === "question")}
        commands={commands}
        onDelete={canManage ? () => setDeleteOpen(true) : undefined}
      />
      {dialog}
      {creating && privateSpace && (
        <CreateChannelDialog
          open
          onOpenChange={setCreateOpen}
          workspaceId={privateSpace.id}
          workspaceName={privateSpace.name}
          capabilities={workspaceCapabilities(privateSpace)}
          onCreated={(id) => openChannel(id, privateSpace.id)}
        />
      )}
      <DeleteAgentDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        agent={agent}
        onDeleted={onDeleted}
      />
    </>
  );
}

function AgentHeaderLayout({
  agent,
  mode,
  onClose,
  seats,
  needsReply,
  commands = [],
  onDelete,
}: Pick<AgentHeaderProps, "agent" | "mode" | "onClose"> & {
  seats?: AgentRuntimeStateDto["seats"];
  needsReply?: boolean;
  commands?: AgentHeaderCommand[];
  onDelete?: () => void;
}): JSX.Element | null {
  const compact = mode === "side";
  const avatarObjectUrl = useAgentAvatarObjectUrl(agent.avatar_url);
  const presence = useAgentPresence(agent.id);
  const displayName = agent.display_name || agent.name;
  const presenceDisplay = agentWorkStatus(presence, seats, needsReply);
  const deleteAction = {
    id: "delete",
    label: t("agents.delete"),
    icon: iconMarkup(DeleteIcon),
    destructive: true,
  };
  const nativeActions = commands
    .filter((command) => !command.disabled)
    .map((command) => ({
      id: command.id,
      label: command.label,
      icon: iconMarkup(command.Icon),
      primary: command.id === "message",
    }));
  const onNativeAction = ({ id }: { id: string }) => {
    if (id === "delete") {
      onDelete?.();
      return;
    }
    const command = commands.find((item) => item.id === id);
    if (command && !command.disabled) command.run();
  };
  const fullActions = [...nativeActions, ...(onDelete ? [deleteAction] : [])];
  const fullBar = useNativeBar(
    compact
      ? null
      : {
          title: t("agentPage.agents"),
          titleAction: null,
          actions: fullActions.length ? [fullActions] : [],
          overflow: { label: t("agents.more"), icon: iconMarkup(MoreIcon) },
          tabs: null,
          addTabs: null,
        },
    { action: onNativeAction },
  );
  const compactActions = commands.length
    ? commands.map(({ id, label, title, disabled, run, Icon }) => (
        <HeaderAction
          key={id}
          compact
          label={label}
          title={title}
          disabled={disabled}
          onClick={run}
        >
          <Icon className="size-3.5" />
        </HeaderAction>
      ))
    : null;
  if (compact) {
    return (
      <SidePanelHeader
        onClose={onClose}
        nativeBar={{
          title: displayName,
          subtitle: presenceDisplay.a11yLabel,
          titleAction: null,
          actions: nativeActions.length ? [nativeActions] : [],
          tabs: null,
          addTabs: null,
        }}
        nativeHandlers={{ action: onNativeAction }}
      >
        <ProfileHeaderContent
          compact
          avatar={
            <AgentAvatar
              runtime={agent.runtime}
              size={AVATAR_PX.md}
              avatarObjectUrl={avatarObjectUrl}
              alt={displayName}
            />
          }
          displayName={displayName}
          status={
            <span
              role="img"
              aria-label={presenceDisplay.a11yLabel}
              title={presenceDisplay.detail}
              className={`size-1.5 shrink-0 self-center rounded-full ${PRESENCE_TONE_DOT[presenceDisplay.tone]}`}
            />
          }
          description={agent.description}
          actions={compactActions}
        />
      </SidePanelHeader>
    );
  }

  const message = commands.find(({ id }) => id === "message");
  const auxiliary = commands.filter(({ id }) => id !== "message");
  return (
    <>
      {fullBar.clearance}
      <header className="agent-header-full agent-activity-column">
        <div className="agent-page-identity">
          <span className="agent-page-portrait" key={agent.id}>
            <AgentAvatar
              runtime={agent.runtime}
              size={AVATAR_PX["3xl"]}
              avatarObjectUrl={avatarObjectUrl}
              alt=""
            />
            <span aria-hidden="true" className="agent-portrait-spark" />
          </span>
          <div className="agent-page-name">
            <div className="agent-page-name-line">
              <h1>{displayName}</h1>
              <span
                className="agent-page-presence"
                aria-label={presenceDisplay.a11yLabel}
                title={presenceDisplay.detail}
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${PRESENCE_TONE_DOT[presenceDisplay.tone]}`}
                />
                {presenceDisplay.label}
              </span>
            </div>
            <p>
              {runtimeCliLabel(agent.runtime)}
              {agent.description?.trim() ? <> · {agent.description.trim()}</> : null}
            </p>
          </div>
        </div>
        {!fullBar.active && (message || auxiliary.length > 0 || onDelete) ? (
          <div className="agent-page-actions">
            {message ? (
              <HeaderAction
                compact={false}
                label={message.label}
                title={message.title}
                disabled={message.disabled}
                onClick={message.run}
              >
                <message.Icon className="size-3.5" />
              </HeaderAction>
            ) : null}
            {auxiliary.length > 0 || onDelete ? (
              <AppDropdownMenu
                trigger={
                  <Button type="button" variant="neutral" size="icon" aria-label={t("agents.more")}>
                    <MoreIcon className="size-4" />
                  </Button>
                }
                align="end"
              >
                {auxiliary.map(({ id, run, disabled, Icon, label }) => (
                  <AppDropdownMenuItem key={id} icon={<Icon />} disabled={disabled} onSelect={run}>
                    {label}
                  </AppDropdownMenuItem>
                ))}
                {onDelete ? (
                  <AppDropdownMenuItem icon={<DeleteIcon />} onSelect={onDelete}>
                    <span className="text-error">{t("agents.delete")}</span>
                  </AppDropdownMenuItem>
                ) : null}
              </AppDropdownMenu>
            ) : null}
          </div>
        ) : null}
      </header>
    </>
  );
}
