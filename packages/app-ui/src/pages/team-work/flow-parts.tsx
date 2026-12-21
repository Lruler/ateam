import type { ReactNode } from "react";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { CheckIcon, ChevronDownIcon } from "@/icons";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import type { AgentDto } from "@ateam/shared";
import type { Team } from "@/features/agents/automation/automation-service";

export function Portrait({
  agent,
  avatars,
  tier = "sm",
}: {
  agent: AgentDto;
  avatars: Team["avatars"];
  tier?: keyof typeof AVATAR_PX;
}) {
  return (
    <AgentAvatar
      avatarObjectUrl={avatars.get(agent.id)}
      size={AVATAR_PX[tier]}
      runtime={agent.runtime}
      alt=""
    />
  );
}
export type Choice = { id: string; title: string; icon?: ReactNode; disabled?: boolean };
export function Pick({
  label,
  choices,
  value,
  children,
  onPick,
  locked,
  disabled,
  className = "",
}: {
  label: string;
  choices: Choice[];
  value: string;
  children: ReactNode;
  onPick: (id: string) => void;
  locked?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const caption = choices.find((entry) => entry.id === value)?.title;
  if (locked)
    return (
      <div className={className} title={label}>
        {children}
      </div>
    );
  return (
    <AppDropdownMenu
      align="center"
      modal={false}
      contentClassName="af-choices"
      trigger={
        <button
          type="button"
          disabled={disabled || !choices.length}
          className={`focus-outline ${className}`}
          aria-label={[label, caption].filter(Boolean).join(" · ")}
        >
          {children}
          <ChevronDownIcon className="af-chevron" aria-hidden />
        </button>
      }
    >
      {choices.map((option) => (
        <AppDropdownMenuItem
          key={option.id}
          icon={option.icon ?? null}
          disabled={option.disabled}
          trailing={option.id === value ? <CheckIcon aria-hidden className="size-3.5" /> : null}
          onSelect={() => {
            if (option.id !== value) onPick(option.id);
          }}
        >
          {option.title}
        </AppDropdownMenuItem>
      ))}
    </AppDropdownMenu>
  );
}

// A single path across the three live controls. Labels, selection and keyboard
// focus remain native DOM controls even when motion is disabled.
export function Thread() {
  return (
    <svg className="af-thread" viewBox="0 0 600 110" preserveAspectRatio="none" aria-hidden>
      {[0, 300].map((x) => (
        <g key={x} transform={`translate(${x} 0)`}>
          <path className="af-stitch" d="M0 55 Q80 15 150 55T300 55" />
          <path className="af-wave" d="M0 55 Q80 95 150 55T300 55" />
          <path className="af-line" d="M0 55H300" />
          <path className="af-trace" pathLength="100" d="M0 55H300" />
        </g>
      ))}
    </svg>
  );
}
