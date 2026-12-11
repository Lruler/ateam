import { ChannelIcon } from "@/components/channel-icon";
import { useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ArrowUpRightIcon, DownloadIcon } from "@/icons";
import { saveAttachmentToDisk } from "@/features/messages/model/save-attachment";
import { localeTag, t } from "@/lib/i18n";
import type { DiffSource } from "./project-diff-renderer";
import { ProjectDiffContent, ProjectDiffLayout, recordedDiff } from "./project-file-diff";
import type {
  ProjectTaskEvent,
  ProjectWorkChange,
  ProjectWorkCommit,
  ProjectWorkTurn,
  TimelineItem,
} from "./project-work-timeline";

type ChangeItem = Extract<TimelineItem, { kind: "change" }>;

export function taskEventLabel(task: Extract<TimelineItem, { kind: "task" }>["task"]) {
  return t(
    task.kind === "task_claimed" && task.actor_kind === "user"
      ? "projects.task_assigned"
      : `projects.${task.kind}`,
  );
}

function hasFileContent(file: ProjectWorkChange) {
  return Boolean(recordedDiff(file)) || (file.kind !== "move" && file.after != null);
}

export function hasProjectChangeContent(item: ChangeItem) {
  return item.files.some(hasFileContent);
}

function ChangeDetail({ files, split }: { files: ProjectWorkChange[]; split: boolean }) {
  const byPath = useMemo(() => {
    const groups = new Map<string, { file: ProjectWorkChange; source?: DiffSource }[]>();
    const ordered = [...files].sort((a, b) => a.started_at - b.started_at || a.at - b.at);
    for (const file of ordered) {
      const entry = { file, source: recordedDiff(file) };
      const group = groups.get(file.path);
      if (group) group.push(entry);
      else groups.set(file.path, [entry]);
    }
    return groups;
  }, [files]);
  const timeFormat = new Intl.DateTimeFormat(localeTag, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  return (
    <>
      {[...byPath].map(([path, changes]) => (
        <section className="project-work-change-file" key={path}>
          <h3 dir="auto">{path}</h3>
          {changes.map(({ file, source }) => (
            <div className="project-work-change-edit" key={file.id}>
              <div className="project-work-change-meta">
                <time dateTime={new Date(file.at).toISOString()}>{timeFormat.format(file.at)}</time>
                <span>{t(`projects.change_${file.kind}`)}</span>
                {file.truncated && <span>{t("projects.truncated")}</span>}
              </div>
              <ProjectDiffContent
                split={split}
                source={source}
                fallback={
                  file.kind === "move" && file.after ? (
                    t("projects.movedTo", { path: file.after })
                  ) : file.after != null ? (
                    <>
                      <p>{t("projects.afterOnly")}</p>
                      <pre>{file.after}</pre>
                    </>
                  ) : undefined
                }
              />
            </div>
          ))}
        </section>
      ))}
    </>
  );
}

export function ProjectChangeDialog(props: {
  item: ChangeItem;
  onClose: () => void;
  openSource: () => void;
}) {
  return <ProjectActivityDialog {...props} title={t("projects.timelineDiff")} />;
}

export function ProjectTurnDialog(props: {
  item: ProjectWorkTurn;
  title: string;
  onClose: () => void;
  openSource: () => void;
  openTask: (task: ProjectTaskEvent) => void;
  openCommit: (commit: ProjectWorkCommit) => void;
}) {
  const { item, openTask, openCommit } = props;
  return (
    <ProjectActivityDialog {...props}>
      {item.tasks.length > 0 && (
        <section className="project-work-turn-activity">
          <h3>{t("projects.timelineTaskActivity")}</h3>
          <ul>
            {item.tasks
              .slice()
              .reverse()
              .map((task) => (
                <li key={task.id}>
                  <button type="button" onClick={() => openTask(task)}>
                    <span>{taskEventLabel(task)}</span>
                    <strong dir="auto">
                      #{task.number} {task.title}
                    </strong>
                    <ArrowUpRightIcon className="size-3" aria-hidden />
                  </button>
                </li>
              ))}
          </ul>
        </section>
      )}
      {item.commits.length > 0 && (
        <section className="project-work-turn-activity">
          <h3>{t("projects.timelineCommit")}</h3>
          <ul>
            {item.commits
              .slice()
              .reverse()
              .map((commit) => (
                <li key={commit.id}>
                  <button type="button" onClick={() => openCommit(commit)}>
                    {commit.repository && <span dir="auto">{commit.repository}</span>}
                    <strong dir="auto">{commit.title}</strong>
                    <ArrowUpRightIcon className="size-3" aria-hidden />
                  </button>
                </li>
              ))}
          </ul>
        </section>
      )}
      {item.artifacts.length > 0 && (
        <section className="project-work-turn-activity">
          <h3>{t("projects.timelineAttachmentCount", { n: item.artifacts.length })}</h3>
          <ul>
            {item.artifacts.map((file) => (
              <li key={file.id}>
                {file.attachment_id ? (
                  <button
                    type="button"
                    onClick={() =>
                      void saveAttachmentToDisk({ id: file.attachment_id!, filename: file.path })
                    }
                  >
                    <strong dir="auto">{file.path}</strong>
                    <DownloadIcon className="size-3" aria-hidden />
                  </button>
                ) : (
                  <span dir="auto">{file.path}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </ProjectActivityDialog>
  );
}

function ProjectActivityDialog({
  item,
  title,
  onClose,
  openSource,
  children,
}: {
  item: ChangeItem | ProjectWorkTurn;
  title: string;
  onClose: () => void;
  openSource: () => void;
  children?: React.ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const origin =
    item.sourceKind === "direct_pair" ? t("messages.directMessage") : item.channelTitle;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="project-work-change-dialog"
        cornerBand="top"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          const focused = document.activeElement;
          trigger.current = focused instanceof HTMLElement ? focused : null;
          event.preventDefault();
          body.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="project-work-change-heading">
          <DialogTitle className="break-words">{title}</DialogTitle>
          <div className="project-work-change-origin">
            <time dateTime={new Date(item.at).toISOString()}>
              {new Intl.DateTimeFormat(localeTag, {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
              }).format(item.at)}
            </time>
            <span dir="auto">{item.agentName}</span>
            <button
              type="button"
              className="project-work-source focus-outline"
              aria-label={
                item.sourceKind === "direct_pair"
                  ? t("projects.openTimelineEvent")
                  : t("projects.openSource", { name: origin })
              }
              onClick={openSource}
            >
              {item.sourceKind !== "direct_pair" && <ChannelIcon variant="utility" density="sm" />}
              <span>{origin}</span>
              <ArrowUpRightIcon className="size-3" aria-hidden />
            </button>
            {item.files.some(recordedDiff) && (
              <ProjectDiffLayout split={split} onChange={setSplit} />
            )}
          </div>
        </DialogHeader>
        <div
          ref={body}
          className="project-work-change-body focus-outline"
          role="region"
          aria-label={t(
            item.kind === "turn" ? "projects.timelineTurnDetail" : "projects.fileComparison",
          )}
          tabIndex={0}
        >
          {children}
          <ChangeDetail key={item.id} files={item.files} split={split} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
