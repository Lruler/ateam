import { t } from "@/lib/i18n";
import type { ProjectStudio } from "@/navigation/project-studio";
import "./work-navigation.css";

/** When the desktop explorer is absent, keep its project scope and two work views reachable. */
export function WorkNavigation({
  studio,
  showProjectSelector = true,
}: {
  studio: ProjectStudio;
  showProjectSelector?: boolean;
}) {
  return (
    <nav aria-label={t("ui.section.work")} className="work-navigation" data-placement="tabs">
      {showProjectSelector && (
        <select
          className="compact-project-scope focus-outline"
          aria-label={t("ui.studio.scope")}
          value={studio.project ?? ""}
          disabled={studio.pending || studio.failed}
          onChange={(e) => studio.changeProject(e.target.value)}
        >
          <option value="">
            {studio.pending
              ? t("common.loading")
              : studio.failed
                ? t("ui.studio.scopeError")
                : t("ui.studio.all")}
          </option>
          {studio.project && !studio.projects.some((p) => p.id === studio.project) && (
            <option value={studio.project}>{t("ui.studio.unavailable")}</option>
          )}
          {studio.projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      )}
      {(
        [
          ["work", t("teamWork.execution")],
          ["changes", t("taskPage.deliveryRecords")],
        ] as const
      ).map(([id, label]) => (
        <button
          data-work-view={id}
          key={id}
          type="button"
          className="focus-outline"
          aria-current={(studio.review ? "changes" : "work") === id ? "page" : undefined}
          onClick={() => studio.open(id)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
