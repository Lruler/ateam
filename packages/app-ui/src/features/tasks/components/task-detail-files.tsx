import { useId, useMemo, useState, type ReactNode } from "react";
import { ChevronRightIcon, FileIcon } from "@/icons";
import { localeTag, t } from "@/lib/i18n";
import { ProjectDiffContent, recordedDiff } from "@/features/workspaces/project-file-diff";
import {
  canReferenceChange,
  type TaskEvidenceChange,
  type TaskEvidenceCommit,
} from "../hooks/use-task-execution-evidence";
import "@/features/workspaces/project.css";
import "./task-detail-files.css";

export type LineReference = {
  path: string;
  number: number;
  side: "old" | "new";
  record: string;
  recipient: string;
};

interface TaskDetailFilesProps {
  commits?: readonly TaskEvidenceCommit[];
  changes: readonly TaskEvidenceChange[];
  isPending: boolean;
  isError: boolean;
  hasMoreChanges: boolean;
  available: boolean;
  onRetry: () => void;
  actions?: ReactNode;
  recipient?: string;
  onReference?: (point: LineReference) => void;
  reference?: LineReference | null;
}

function groupChanges(changes: readonly TaskEvidenceChange[]) {
  const byPath = new Map<string, TaskEvidenceChange[]>();
  for (const change of [...changes].sort((a, b) => b.at - a.at || b.started_at - a.started_at)) {
    const revisions = byPath.get(change.path);
    if (revisions) revisions.push(change);
    else byPath.set(change.path, [change]);
  }
  return [...byPath];
}

export function TaskDetailFiles({
  changes,
  commits = [],
  isPending,
  isError,
  hasMoreChanges,
  available,
  onRetry,
  actions,
  recipient,
  onReference,
  reference,
}: TaskDetailFilesProps) {
  const id = useId();
  const groups = useMemo(() => groupChanges(changes), [changes]);
  const [open, setOpen] = useState<{ path: string; recordId?: string } | null>(null);
  const empty =
    available &&
    !isError &&
    !isPending &&
    !hasMoreChanges &&
    groups.length === 0 &&
    !commits.length;
  const formatTime = new Intl.DateTimeFormat(localeTag, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <section className="task-detail-files" data-task-detail-files aria-labelledby={`${id}-heading`}>
      <div className="task-detail-files-heading">
        <div className="task-detail-files-summary">
          <h3 id={`${id}-heading`}>
            <FileIcon aria-hidden />
            {t("taskPage.fileChanges")}
            {groups.length > 0 && <span className="task-detail-files-count">{groups.length}</span>}
          </h3>
          {available && (
            <span className="task-detail-files-window">
              {t(empty ? "taskPage.noTaskFileChanges" : "projects.changeWindow")}
            </span>
          )}
        </div>
        {actions}
      </div>
      {!isError &&
        available &&
        commits.map((commit) => (
          <details key={commit.id} className="text-xs py-2 break-words" data-task-commit>
            <summary className="focus-outline cursor-pointer font-medium">
              {t("tasks.linkedCommit")} · {commit.title}
            </summary>
            <span className="text-text-muted">
              {[commit.repository, commit.agent_name, formatTime.format(commit.at)]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </details>
        ))}
      {isError ? (
        <div className="task-detail-files-notice" role="status">
          {t("teamWork.readFailure")}
          <button type="button" className="focus-outline" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </div>
      ) : isPending && !groups.length ? (
        <p className="task-detail-files-notice" role="status">
          {t("common.loading")}
        </p>
      ) : !available && !groups.length ? (
        <p className="task-detail-files-notice">{t("taskPage.taskFileEvidenceUnavailable")}</p>
      ) : null}
      {groups.length > 0 && (
        <ul className="task-detail-file-list">
          {groups.map(([path, revisions], index) => {
            const expanded = open?.path === path;
            const latest = revisions[0]!;
            const selected =
              (expanded && revisions.find((record) => record.id === open.recordId)) || latest;
            const panel = `${id}-file-${index}`;
            const label = (record: TaskEvidenceChange) =>
              [
                t(`projects.change_${record.kind}`),
                record.agent_name,
                formatTime.format(record.at),
                record.association === "shared_turn" && t("taskPage.evidenceSharedTurn"),
              ]
                .filter(Boolean)
                .join(" · ");
            return (
              <li key={path}>
                <button
                  type="button"
                  className="task-detail-file-toggle focus-outline"
                  aria-expanded={expanded}
                  aria-controls={expanded ? panel : undefined}
                  onClick={() => setOpen(expanded ? null : { path })}
                >
                  <FileIcon aria-hidden />
                  <span className="task-detail-file-path" title={path} dir="auto">
                    {path}
                  </span>
                  <span className="task-detail-file-kind" data-kind={latest.kind}>
                    {t(`projects.change_${latest.kind}`)}
                    {latest.association === "shared_turn" && (
                      <small>{t("taskPage.evidenceSharedTurn")}</small>
                    )}
                  </span>
                  <ChevronRightIcon className="task-detail-file-chevron" aria-hidden />
                </button>
                {expanded && (
                  <div className="task-detail-file-preview" id={panel}>
                    {revisions.length > 1 ? (
                      <label className="task-detail-file-revision">
                        <span>{t("taskPage.fileChangeRecord")}</span>
                        <select
                          className="focus-outline"
                          value={selected.id}
                          onChange={(event) => setOpen({ path, recordId: event.target.value })}
                        >
                          {revisions.map((record) => (
                            <option key={record.id} value={record.id}>
                              {label(record)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p className="task-detail-file-byline" dir="auto">
                        {label(selected)}
                      </p>
                    )}
                    {selected.truncated && (
                      <p className="task-detail-file-byline">{t("projects.truncated")}</p>
                    )}
                    <ProjectDiffContent
                      key={selected.id}
                      source={recordedDiff(selected)}
                      selectedLine={reference?.record === selected.id ? reference : undefined}
                      onSelectLine={
                        onReference && recipient && canReferenceChange(selected, recipient)
                          ? (line) =>
                              onReference({
                                recipient,
                                path,
                                number: line.number,
                                side: line.side,
                                record: selected.id,
                              })
                          : undefined
                      }
                      split={false}
                      fallback={
                        selected.kind === "move" && selected.after ? (
                          t("projects.movedTo", { path: selected.after })
                        ) : selected.kind !== "upload" && selected.after != null ? (
                          <>
                            <p>{t("projects.afterOnly")}</p>
                            <pre>{selected.after}</pre>
                          </>
                        ) : undefined
                      }
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {available && hasMoreChanges && (
        <p className="task-detail-files-notice">{t("projects.timelineLimited")}</p>
      )}
    </section>
  );
}
