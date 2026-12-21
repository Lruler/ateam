import { locale } from "@/lib/i18n";
import { routes, useNav } from "@/router";
import { t } from "@/lib/i18n";
import type { ProjectStudio } from "@/navigation/project-studio";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { InboxIcon, CheckIcon, ChevronDownIcon, FolderIcon, LayersIcon } from "@/icons";
import "./work-navigation.css";

export function WorkNavigation({
  studio,
  reviewCount,
  showProjectSelector = true,
}: {
  studio: ProjectStudio;
  reviewCount?: React.ReactNode;
  showProjectSelector?: boolean;
}) {
  const nav = useNav();
  return (
    <nav aria-label={t("ui.section.work")} className="work-navigation" data-placement="tabs">
      {showProjectSelector && (
        <AppDropdownMenu
          align="start"
          modal={false}
          contentClassName="work-location-menu"
          trigger={
            <button
              type="button"
              className="work-location focus-outline"
              disabled={studio.pending || studio.failed}
              aria-label={t("ui.studio.scope")}
            >
              <FolderIcon aria-hidden />
              <span dir="auto">
                {studio.pending
                  ? t("common.loading")
                  : studio.failed
                    ? t("ui.studio.scopeError")
                    : studio.project
                      ? (studio.projects.find((p) => p.id === studio.project)?.name ??
                        t("ui.studio.unavailable"))
                      : t("ui.studio.all")}
              </span>
              <ChevronDownIcon aria-hidden />
            </button>
          }
        >
          {[{ id: "", name: t("ui.studio.all") }, ...studio.projects].map((p) => (
            <AppDropdownMenuItem
              key={p.id}
              icon={p.id ? <FolderIcon aria-hidden /> : <LayersIcon aria-hidden />}
              onSelect={() => studio.changeProject(p.id)}
              trailing={p.id === (studio.project ?? "") ? <CheckIcon aria-hidden /> : null}
            >
              {p.name}
            </AppDropdownMenuItem>
          ))}
        </AppDropdownMenu>
      )}
      <button
        className="focus-outline"
        data-work-view="inbox"
        aria-current={studio.projectView === "inbox" ? "page" : undefined}
        onClick={() => studio.open("inbox")}
      >
        <InboxIcon />
        {t("teamWork.inbox")}
        {reviewCount}
      </button>
      <button className="focus-outline" onClick={() => studio.open("tasks")}>
        <LayersIcon />
        {locale === "zh" ? "全部任务" : "All tasks"}
      </button>
      {studio.project && (
        <button className="focus-outline" onClick={() => nav.go(routes.project(studio.project!))}>
          <FolderIcon />
          {locale === "zh" ? "返回项目" : "Open project"}
        </button>
      )}
    </nav>
  );
}
