import { useRef, type Ref } from "react";
import { MagicMark } from "@/features/tasks/message-delegation/magic-moment";
import type { AgentDto } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { useAgentAvatarObjectUrl } from "@/features/agents/hooks/avatar-hooks";
import { CheckIcon, ChevronDownIcon } from "@/icons";
import { t } from "@/lib/i18n";

export function ComposerLeadToggle({
  anchor,
  active,
  disabled,
  toggle,
}: {
  anchor?: Ref<HTMLButtonElement>;
  active: boolean;
  disabled: boolean;
  toggle: () => void;
}) {
  return (
    <button
      ref={anchor}
      type="button"
      className="cw-compose-lead-toggle"
      title={t(active ? "conversationShell.leadToggleOff" : "conversationShell.leadToggleOn")}
      aria-pressed={active}
      disabled={disabled}
      onClick={toggle}
    >
      <MagicMark />
      Lead
    </button>
  );
}

export function ComposerLeadRecipient({
  agents,
  current,
  preferredId,
  disabled,
  onSelect,
  onResume,
}: {
  agents: readonly AgentDto[];
  current?: AgentDto;
  preferredId?: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onResume: () => void;
}) {
  const selected = useRef(false);
  const chooseLabel = t("conversationShell.leadRequestChoose");
  return (
    <AppDropdownMenu
      side="top"
      align="start"
      modal={false}
      contentClassName="cw-compose-lead-menu"
      onCloseAutoFocus={(event) => {
        if (!selected.current) return;
        selected.current = false;
        event.preventDefault();
        onResume();
      }}
      trigger={
        <button
          type="button"
          className="cw-compose-lead-recipient"
          aria-label={
            current ? `${chooseLabel} · ${current.display_name || current.name}` : chooseLabel
          }
          disabled={disabled || agents.length === 0}
        >
          {current && <LeadAvatar agent={current} />}
          <span className="min-w-0 truncate">
            {current ? current.display_name || current.name : chooseLabel}
          </span>
          <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
        </button>
      }
    >
      {agents.map((agent) => (
        <AppDropdownMenuItem
          key={agent.id}
          icon={<LeadAvatar agent={agent} />}
          trailing={
            <span className="flex items-center gap-2">
              {agent.id === preferredId ? t("conversationShell.leadRequestDefault") : null}
              {agent.id === current?.id ? <CheckIcon className="size-3" /> : null}
            </span>
          }
          onSelect={() => {
            selected.current = true;
            onSelect(agent.id);
          }}
        >
          {agent.display_name || agent.name}
        </AppDropdownMenuItem>
      ))}
    </AppDropdownMenu>
  );
}

function LeadAvatar({ agent }: { agent: AgentDto }) {
  const avatar = useAgentAvatarObjectUrl(agent.avatar_url);
  return (
    <AgentAvatar runtime={agent.runtime} avatarObjectUrl={avatar} size={AVATAR_PX.xs} alt="" />
  );
}
