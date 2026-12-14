import { type ComponentType, type SVGProps } from "react";
import { ActivityIcon, AlarmIcon, SettingsIcon, UserIcon } from "@/icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { AgentSideSection } from "../model/side-section-access";

export type AgentSection = AgentSideSection;

interface SectionItem {
  id: AgentSection;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  hint: string;
}

export const agentSections = (): ReadonlyArray<SectionItem> => [
  {
    id: "activity",
    label: t("agents.activity"),
    icon: ActivityIcon,
    hint: t("agents.perChannelExecutionTrace"),
  },
  {
    id: "profile",
    label: t("agents.profile"),
    icon: UserIcon,
    hint: t("agents.identityRuntimeModel"),
  },
  {
    id: "schedules",
    label: t("agents.schedules"),
    icon: AlarmIcon,
    hint: "Cron / interval / one-shot wakeups.",
  },
  {
    id: "settings",
    label: t("ui.settings"),
    icon: SettingsIcon,
    hint: t("agents.configurationHint"),
  },
];

export function AgentSectionTabs<T extends string>({
  sections,
  active,
  onChange,
}: {
  sections: readonly {
    id: T;
    label: string;
    icon: ComponentType<SVGProps<SVGSVGElement>>;
    hint?: string;
  }[];
  active: T | null;
  onChange: (section: T) => void;
}): JSX.Element {
  return (
    <nav aria-label={t("agents.agentSections")} className="agent-section-tabs scrollbar-hide">
      {sections.map((item) => {
        const selected = item.id === active;
        const Icon = item.icon;

        return (
          <button
            key={item.id}
            type="button"
            aria-current={selected ? "page" : undefined}
            onClick={() => onChange(item.id)}
            title={item.hint}
            className={cn(
              "agent-section-tab focus-outline",
              selected && "agent-section-tab-selected",
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
