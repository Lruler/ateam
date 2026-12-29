import type { JSX, ReactNode } from "react";
import {
  ArrowDownToLineIcon,
  BellIcon,
  MembersIcon,
  SearchIcon,
  SettingsIcon,
  TaskIcon,
  ClockIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { Brandmark } from "@/components/brand/brandmark";
import { useResizableWidth } from "@/hooks/use-resizable-width";
import { useNarrowExplorer } from "@/navigation/layout";
import type { ProjectStudio } from "@/navigation/project-studio";
import { SplitterTrack } from "./splitter-track";
import "./workspace-sidebar.css";

const minExplorerWidth = 184;
const maxExplorerWidth = 400;

export type AppSection =
  | "work"
  | "projects"
  | "chat"
  | "activity"
  | "tasks"
  | "members"
  | "computers"
  | "settings"
  | "me";

export function deriveNavRailDots(input: {
  workspaceUnread: Record<string, number> | undefined;
  activityItemCount: number | undefined;
  directUnread?: boolean;
}): { chat: boolean; activity: boolean } {
  return {
    chat:
      Boolean(input.directUnread) ||
      (input.activityItemCount ?? 0) > 0 ||
      Object.values(input.workspaceUnread ?? {}).some((count) => count > 0),
    activity: (input.activityItemCount ?? 0) > 0,
  };
}

export function NavRail({
  current,
  reminderCount,
  update,
  studio,
  conversations,
  onOpenAgents,
  onOpenTasks,
  onOpenAutomation,
  agentDirectoryActive,
  search,
  onSearch,
}: {
  current: AppSection;
  studio: ProjectStudio;
  conversations: (navigationActions: ReactNode) => ReactNode;
  onOpenAgents: () => void;
  onOpenTasks: () => void;
  onOpenAutomation?: () => void;
  agentDirectoryActive: boolean;
  reminderCount: number;
  search?: ReactNode;
  onSearch?: () => void;
  update?: { label: string; onClick: () => void } | null;
}): JSX.Element {
  const narrow = useNarrowExplorer();
  const layout = useResizableWidth({
    storageKey: "ateam.layout.explorer-width",
    defaultWidth: narrow ? 214 : 244,
    min: minExplorerWidth,
    max: maxExplorerWidth,
    cssVar: "--explorer-width",
  });
  return (
    <>
      <aside
        id="ateam-explorer"
        aria-label={t("ui.studio.explorer")}
        className="nav-rail project-studio-sidebar"
        data-explorer
      >
        <header className="ateam-conversation-brand">
          <Brandmark className="h-7 w-9 shrink-0" />
          <strong>Ateam</strong>
          <div className="ateam-rail-search flex shrink-0 items-center gap-1" data-explorer-search>
            {reminderCount > 0 && (
              <button
                type="button"
                className="ateam-sidebar-icon focus-outline relative"
                data-chat-reminders
                aria-label={t("ui.chatRemindersCount", { count: reminderCount })}
                aria-current={current === "activity" ? "page" : undefined}
                title={t("ui.chatReminders")}
                onClick={() => studio.open("activity")}
              >
                <BellIcon className="size-4" aria-hidden />
                <i aria-hidden />
              </button>
            )}
            {search ?? (
              <button
                type="button"
                className="ateam-sidebar-icon focus-outline"
                onClick={onSearch}
                aria-label={t("common.search")}
                title={t("common.search")}
              >
                <SearchIcon className="size-4" />
              </button>
            )}
          </div>
        </header>
        <div className="ateam-explorer-conversations">
          {conversations(
            <>
              <button
                type="button"
                className="studio-action focus-outline"
                data-nav-destination="tasks"
                aria-current={
                  (current === "work" && !studio.automation) || current === "tasks"
                    ? "page"
                    : undefined
                }
                onClick={onOpenTasks}
              >
                <TaskIcon className="size-4" aria-hidden />
                <span>{t("taskPage.myTasks")}</span>
              </button>
              <button
                type="button"
                className="studio-action focus-outline"
                data-nav-destination="automation"
                aria-current={current === "work" && studio.automation ? "page" : undefined}
                onClick={onOpenAutomation ?? (() => studio.open("rules"))}
              >
                <ClockIcon className="size-4" aria-hidden />
                <span>{t("teamWork.rules")}</span>
              </button>
              <button
                type="button"
                className="studio-action focus-outline"
                data-nav-destination="members"
                aria-current={agentDirectoryActive ? "page" : undefined}
                onClick={onOpenAgents}
              >
                <MembersIcon className="size-4" aria-hidden />
                <span>{t("ui.agents")}</span>
              </button>
            </>,
          )}
        </div>
        <div className="explorer-footer">
          <button
            type="button"
            className="studio-action focus-outline"
            data-nav-destination="settings"
            aria-current={current === "settings" ? "page" : undefined}
            onClick={() => studio.open("settings")}
          >
            <SettingsIcon className="size-4" />
            <span>{t("ui.settings")}</span>
          </button>
          {update && (
            <button
              type="button"
              className="ateam-sidebar-icon focus-outline"
              aria-label={update.label}
              title={update.label}
              onClick={update.onClick}
            >
              <ArrowDownToLineIcon className="size-4" />
            </button>
          )}
        </div>
      </aside>
      <SplitterTrack
        label={t("ui.studio.resizeExplorer")}
        controls="ateam-explorer"
        gap="var(--frame-padding, 0px)"
        value={{ now: layout.width, min: minExplorerWidth, max: maxExplorerWidth }}
        active={layout.isDragging}
        onPointerDown={layout.startResize}
        onKeyDown={layout.resizeWithKeys}
      />
    </>
  );
}
