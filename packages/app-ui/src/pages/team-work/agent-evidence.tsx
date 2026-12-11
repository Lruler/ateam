import { useState } from "react";
import { toast } from "@/lib/toast";
import { openEvidenceSource } from "./evidence-source";
import type { ProjectWork } from "@silverhand/shared";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { ProjectChangeDialog } from "@/features/workspaces/project-work-detail";
import { type TimelineItem } from "@/features/workspaces/project-work-timeline";
import { ArrowUpRightIcon, ChevronRightIcon, CodeIcon, FileIcon } from "@/icons";
import { localeTag, t } from "@/lib/i18n";
import { useNav } from "@/router";
import {
  recentEvidence,
  type WorkEvidence,
  type WorkFile,
  type WorkCommit,
} from "./team-work-model";
import "@/features/workspaces/project-work-timeline.css";

export function useEvidenceActions(
  projectId: string,
  work: ProjectWork,
  onJump: (target: MessageJumpTarget) => boolean,
) {
  const nav = useNav();
  const [opened, setOpened] = useState<{ id: string; agentId: string } | null>(null);
  const selected =
    opened && work.changes.find((r) => r.id === opened.id && r.agent_id === opened.agentId);
  const detail: Extract<TimelineItem, { kind: "change" }> | null = selected
    ? {
        kind: "change",
        id: selected.id,
        at: selected.at,
        agentId: selected.agent_id,
        agentName: selected.agent_name,
        channelId: selected.channel_id,
        channelTitle: selected.channel_title,
        sourceKind: selected.source_kind ?? "workspace",
        files: [selected],
      }
    : null;
  const source = (r: WorkFile | WorkCommit) => {
    if (!openEvidenceSource(r, projectId, onJump, nav.go)) {
      toast.error(t("teamWork.sourceNotReady"));
    }
  };
  const open = (entry: WorkEvidence) => {
    if (entry.kind === "file" && entry.record.kind !== "upload")
      setOpened({ id: entry.record.id, agentId: entry.record.agent_id });
    else source(entry.record);
  };
  const dialog =
    detail && selected ? (
      <ProjectChangeDialog
        item={detail}
        onClose={() => setOpened(null)}
        openSource={() => source(selected)}
      />
    ) : null;
  return { open, source, dialog };
}

export function AgentEvidence({
  agentId,
  projectId,
  work,
  onJump,
}: {
  agentId: string;
  projectId: string;
  work: ProjectWork;
  onJump: (target: MessageJumpTarget) => boolean;
}) {
  const { open, dialog } = useEvidenceActions(projectId, work, onJump);
  const [limit, setLimit] = useState(5);
  const entries = recentEvidence(work, agentId);
  const format = new Intl.DateTimeFormat(localeTag, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <section className="tw-section" aria-label={t("teamWork.evidence")}>
      <div className="tw-section-title">
        <h3>
          <CodeIcon aria-hidden />
          {t("teamWork.evidence")}
        </h3>
        <small>{t("projects.changeWindow")}</small>
      </div>
      {entries.length ? (
        <ul className="tw-results">
          {entries.slice(0, limit).map((entry) => {
            const r = entry.record;
            const label =
              entry.kind === "file"
                ? t(`projects.change_${entry.record.kind}`)
                : t("projects.timelineCommit");
            const name = entry.kind === "file" ? entry.record.path : entry.record.title;
            return (
              <li key={entry.kind + r.id}>
                <button
                  type="button"
                  className="tw-result focus-outline"
                  onClick={() => open(entry)}
                >
                  <span className="tw-file-icon">
                    {entry.kind === "file" ? <FileIcon aria-hidden /> : <CodeIcon aria-hidden />}
                  </span>
                  <span className="tw-result-main">
                    <strong dir="auto">{name}</strong>
                    <small dir="auto">
                      {[
                        label,
                        r.task && `#${r.task.number}`,
                        r.source_kind === "direct_pair"
                          ? t("messages.directMessage")
                          : r.channel_title,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  <time dateTime={new Date(r.at).toISOString()}>{format.format(r.at)}</time>
                  {entry.kind === "file" && entry.record.kind !== "upload" ? (
                    <ChevronRightIcon aria-hidden />
                  ) : (
                    <ArrowUpRightIcon aria-hidden />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="tw-note">
          {t(work.has_more_changes ? "teamWork.noEvidenceInWindow" : "teamWork.noEvidence")}
        </p>
      )}
      {entries.length > limit && (
        <button
          type="button"
          className="tw-more focus-outline"
          onClick={() => setLimit(limit + 10)}
        >
          {t("teamWork.more")}
        </button>
      )}
      {work.has_more_changes && <small className="tw-tail">{t("projects.timelineLimited")}</small>}
      {dialog}
    </section>
  );
}
