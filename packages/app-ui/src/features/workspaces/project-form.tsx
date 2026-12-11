import { useId } from "react";
import { ProjectBriefSchema, type ProjectBrief, type ProjectLink } from "@silverhand/shared";
import { Input, Label, Textarea } from "@/components/ui/input";
import { t } from "@/lib/i18n";

export function validateBrief(
  draft: ProjectBrief,
  previous?: ProjectBrief,
): { brief: ProjectBrief } | { error: string } {
  const preserveGoal = previous?.goal === draft.goal;
  const result = ProjectBriefSchema.safeParse(preserveGoal ? { ...draft, goal: "" } : draft);
  if (result.success)
    return { brief: preserveGoal ? { ...result.data, goal: draft.goal } : result.data };
  const issue = result.error.issues[0];
  return {
    error:
      issue?.message === "duplicate_project_link"
        ? t("projects.duplicateLink")
        : issue?.path[0] === "links"
          ? t("projects.invalidLink")
          : t("projects.invalidBrief"),
  };
}

export function BriefFields({
  value,
  change,
}: {
  value: ProjectBrief;
  change: (b: ProjectBrief) => void;
}) {
  const id = useId();
  return (
    <>
      <div className="project-field">
        <Label htmlFor={id + "-goal"}>{t("projects.goal")}</Label>
        <Textarea
          id={id + "-goal"}
          autoFocus
          rows={3}
          maxLength={4000}
          value={value.goal}
          onChange={(e) => change({ ...value, goal: e.target.value })}
        />
      </div>
      <div className="project-field">
        <Label htmlFor={id + "-acceptance"}>{t("projects.acceptance")}</Label>
        <Textarea
          id={id + "-acceptance"}
          rows={3}
          maxLength={8000}
          value={value.acceptance}
          onChange={(e) => change({ ...value, acceptance: e.target.value })}
        />
      </div>
    </>
  );
}

export function LinkFields({
  value,
  change,
}: {
  value: ProjectLink;
  change: (link: ProjectLink) => void;
}) {
  const id = useId();
  return (
    <>
      <div className="project-field">
        <Label required htmlFor={id + "-url"}>
          {t("projects.linkUrl")}
        </Label>
        <Input
          autoFocus
          id={id + "-url"}
          type="url"
          required
          maxLength={2048}
          value={value.url}
          placeholder="https://"
          onChange={(e) => change({ ...value, url: e.target.value })}
        />
      </div>
      <div className="project-field">
        <Label htmlFor={id + "-title"}>{t("projects.linkName")}</Label>
        <Input
          id={id + "-title"}
          maxLength={120}
          value={value.title}
          onChange={(e) => change({ ...value, title: e.target.value })}
        />
      </div>
    </>
  );
}
