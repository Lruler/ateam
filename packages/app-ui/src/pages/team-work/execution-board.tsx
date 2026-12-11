import { useMemo, useState } from "react";
import type { ProjectWork } from "@silverhand/shared";
import { taskStatusLabel } from "@/features/tasks/components/task-status-badge";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { ActivityIcon, CheckIcon, ChevronRightIcon, CodeIcon, FileIcon, TaskIcon } from "@/icons";
import { localeTag, t } from "@/lib/i18n";
import { routes, useNav } from "@/router";
import { ExecutionActivityChart } from "./execution-activity";
import {
  teamDeliveries,
  reviewQueue,
  type MemberWork,
  type WorkEvidence,
  type WorkRun,
} from "./team-work-model";

type DirectoryProps = {
  rows: MemberWork[];
  avatars: ReadonlyMap<string, string | null>;
  openMember: (id: string, stage?: "in_review") => void;
};

function When({ at }: { at: number }) {
  const time = useMemo(
    () =>
      new Intl.DateTimeFormat(localeTag, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    [localeTag],
  );
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>;
}

function Member({
  row,
  avatars,
  openMember,
  status = false,
}: Omit<DirectoryProps, "rows"> & { row: MemberWork; status?: boolean }) {
  return (
    <button
      type="button"
      className="tw-member focus-outline"
      onClick={() => openMember(row.agent.id)}
    >
      <AgentAvatar
        runtime={row.agent.runtime}
        size={AVATAR_PX.xl}
        avatarObjectUrl={avatars.get(row.agent.id)}
        alt=""
      />
      <span>
        <strong dir="auto">{row.name}</strong>
        <small className="tw-member-meta" dir="auto">
          {status && (
            <span className="tw-status" data-status={row.status}>
              <i aria-hidden />
              {t(`projects.teamStatus_${row.status}`)}
            </span>
          )}
          {status && <span aria-hidden>·</span>}
          {row.agent.runtime}
        </small>
      </span>
      <ChevronRightIcon aria-hidden />
    </button>
  );
}

export function MemberDirectory({ rows, avatars, openMember }: DirectoryProps) {
  return (
    <ul className="tw-directory" aria-label={t("teamWork.roster")}>
      {rows.map((row) => (
        <li key={row.agent.id}>
          <Member row={row} avatars={avatars} openMember={openMember} />
        </li>
      ))}
    </ul>
  );
}

function runConversationUrl(projectId: string, run: WorkRun) {
  return run.source_kind === "direct_pair"
    ? routes.chatDirect(run.channel_id)
    : routes.chatChannel(projectId, run.channel_id);
}

export function RunRecord({
  run,
  projectId,
  openTask,
}: {
  run: WorkRun;
  projectId: string;
  openTask: (id: string) => void;
}) {
  const nav = useNav();
  const direct = run.source_kind === "direct_pair";
  const title = run.tool
    ? t("projects.workingTool", { tool: run.tool })
    : t(`projects.run_${run.status}`);
  return (
    <div className="tw-fact">
      {run.task && (
        <button
          type="button"
          className="tw-fact-link focus-outline"
          onClick={() => openTask(run.task!.id)}
        >
          <TaskIcon aria-hidden />
          <span dir="auto">
            #{run.task.number} {run.task.title}
          </span>
        </button>
      )}
      <button
        type="button"
        className="tw-fact-link tw-live-link focus-outline"
        onClick={() => nav.go(runConversationUrl(projectId, run))}
      >
        <ActivityIcon aria-hidden />
        <span dir="auto">
          {title}
          {run.subject && ` · ${run.subject}`}
        </span>
      </button>
      <small>{direct ? t("messages.directMessage") : run.channel_title}</small>
    </div>
  );
}

export function ExecutionBoard({
  rows,
  avatars,
  openMember,
  projectId,
  work,
  openTask,
}: DirectoryProps & {
  projectId: string;
  work: ProjectWork;
  openTask: (id: string) => void;
}) {
  const [filter, setFilter] = useState<"all" | "running" | "in_review">("all");
  const reviewsOnly = filter === "in_review";
  const reviewRows = useMemo(
    () => new Map(rows.map((row) => [row.agent.id, reviewQueue(row)])),
    [rows],
  );
  const reviewCount = [...reviewRows.values()].reduce((n, row) => n + row.tasks.length, 0);
  const reviewIncomplete = [...reviewRows.values()].some((row) => row.incomplete);
  const running = rows.filter((r) => r.status === "running");
  const visible =
    filter === "running"
      ? running
      : reviewsOnly
        ? rows.filter((row) => {
            const r = reviewRows.get(row.agent.id)!;
            return r.tasks.length || r.incomplete;
          })
        : rows;
  const feed = useMemo(() => teamDeliveries(rows), [rows]);
  const [feedLimit, setFeedLimit] = useState(8);
  const nav = useNav();
  const open = (entry: WorkEvidence) =>
    nav.go(
      routes.work() +
        "?" +
        new URLSearchParams({
          project: projectId,
          view: "changes",
          record: entry.kind + ":" + entry.record.id,
        }),
    );

  return (
    <div className="tw-execution">
      <section aria-label={t("teamWork.board")} className="tw-crew">
        <div className="tw-work-heading">
          <h2>{t("teamWork.liveAssignments")}</h2>
          <div className="tw-work-filters" role="group" aria-label={t("teamWork.memberFilter")}>
            <button
              type="button"
              className="focus-outline"
              data-filter="all"
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
            >
              {t("teamWork.allMembers")} <b>{rows.length}</b>
            </button>
            <button
              type="button"
              className="focus-outline"
              data-filter="running"
              aria-pressed={filter === "running"}
              onClick={() => setFilter("running")}
            >
              {t("teamWork.agentRunning")} <b>{running.length}</b>
            </button>
            <button
              type="button"
              className="focus-outline"
              data-filter="in_review"
              aria-pressed={reviewsOnly}
              onClick={() => setFilter("in_review")}
            >
              {taskStatusLabel("in_review")}{" "}
              <b>{reviewIncomplete ? (reviewCount ? "≥" + reviewCount : "—") : reviewCount}</b>
            </button>
          </div>
        </div>
        {visible.length ? (
          <ul className="tw-crew-list">
            {visible.map((row) => {
              const preview = reviewRows.get(row.agent.id)!;
              const firstRun = reviewsOnly ? undefined : row.runs[0];
              const others = (reviewsOnly ? preview.tasks : row.assignments).filter(
                (task) => task.id !== firstRun?.task?.id,
              );
              const stage = row.assignments.find((task) => task.id === firstRun?.task?.id)?.status;
              const count = row.assignments[0]?.open_count;
              return (
                <li key={row.agent.id} data-member={row.agent.id}>
                  <Member row={row} avatars={avatars} openMember={openMember} status />
                  <div className="tw-crew-tasks">
                    {firstRun && (
                      <div className="tw-current-run">
                        {stage && (
                          <span className="tw-task-stage" data-stage={stage}>
                            {taskStatusLabel(stage)}
                          </span>
                        )}
                        <RunRecord run={firstRun} projectId={projectId} openTask={openTask} />
                      </div>
                    )}
                    {!reviewsOnly && !firstRun && row.status === "running" && (
                      <p className="tw-muted">{t("teamWork.busyElsewhere")}</p>
                    )}
                    {!reviewsOnly && !firstRun && row.status !== "running" && !others.length && (
                      <p className="tw-muted">{t("teamWork.noVisibleRun")}</p>
                    )}
                    {(reviewsOnly ? others : others.slice(0, 3)).map((task) => (
                      <button
                        type="button"
                        key={task.id}
                        className="tw-queue-task focus-outline"
                        onClick={() => openTask(task.id)}
                      >
                        <span className="tw-task-number">#{task.number}</span>
                        <strong dir="auto">{task.title}</strong>
                        <span className="tw-task-stage" data-stage={task.status}>
                          {task.status ? taskStatusLabel(task.status) : t("teamWork.assignment")}
                        </span>
                        <ChevronRightIcon aria-hidden />
                      </button>
                    ))}
                    {!reviewsOnly &&
                      (others.length > 3 ||
                        (count ?? 0) >
                          Math.min(3, others.length) +
                            (row.assignments.some((task) => task.id === firstRun?.task?.id)
                              ? 1
                              : 0)) && (
                        <button
                          className="tw-more focus-outline"
                          type="button"
                          onClick={() => openMember(row.agent.id)}
                        >
                          {count != null
                            ? t("teamWork.allAssigned", { count })
                            : t("teamWork.more")}
                        </button>
                      )}
                    {reviewsOnly && preview.incomplete && (
                      <button
                        className="tw-more focus-outline"
                        type="button"
                        onClick={() => openMember(row.agent.id, "in_review")}
                      >
                        {t("teamWork.allReviews")}
                      </button>
                    )}
                    {!reviewsOnly && row.runs.length > 1 && (
                      <button
                        type="button"
                        className="tw-more focus-outline"
                        onClick={() => openMember(row.agent.id)}
                      >
                        {t("teamWork.memberRuns")}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="tw-board-none" role="status">
            {t(reviewsOnly ? "teamWork.noReviews" : "teamWork.noVisibleRunning")}
          </p>
        )}
      </section>
      <ExecutionActivityChart
        rows={rows}
        work={work}
        openTask={openTask}
        openEvidence={open}
      />
      <section className="tw-feed" aria-label={t("teamWork.deliveryFeed")}>
        <div className="tw-work-heading">
          <h2>{t("teamWork.deliveryFeed")}</h2>
          <small
            title={t(
              work.has_more_changes ? "teamWork.boardWindowLimited" : "teamWork.boardWindow",
            )}
          >
            {t(work.has_more_changes ? "teamWork.limitedPeriod" : "projects.changeWindow")}
          </small>
        </div>
        {feed.length ? (
          <ol className="tw-feed-list">
            {feed.slice(0, feedLimit).map((item) => {
              const done = item.kind === "completion";
              const entry = item.kind === "evidence" ? item.entry : null;
              const file = entry?.kind === "file" ? entry.record : null;
              const title = done
                ? `#${item.event.number} ${item.event.title}`
                : (file?.path ?? (entry?.kind === "commit" ? entry.record.title : ""));
              const recordedActor = done ? item.event.actor_name?.trim() : null;
              const actorName =
                done &&
                item.event.actor_kind === "user" &&
                (!recordedActor || recordedActor.toLowerCase() === "user")
                  ? t("teamWork.humanActor")
                  : recordedActor;
              const actor = actorName ? t("teamWork.finishedBy", { name: actorName }) : null;
              const label = done
                ? t("teamWork.taskCompleted")
                : file
                  ? t(`projects.change_${file.kind}`)
                  : t("projects.timelineCommit");
              return (
                <li key={item.key} data-owner={item.owner.agent.id}>
                  <button
                    type="button"
                    className="tw-feed-item focus-outline"
                    onClick={() => (done ? openTask(item.event.task_id) : entry && open(entry))}
                  >
                    <span className="tw-feed-symbol" data-kind={done ? "done" : entry?.kind}>
                      {done ? <CheckIcon /> : file ? <FileIcon /> : <CodeIcon />}
                    </span>
                    <span className="tw-feed-what">
                      <strong dir="auto">{title}</strong>
                      <small>
                        {label}
                        <span aria-hidden> · </span>
                        {item.owner.name}
                        {actor && (
                          <>
                            <span aria-hidden> · </span>
                            {actor}
                          </>
                        )}
                      </small>
                    </span>
                    <When at={item.at} />
                    <ChevronRightIcon aria-hidden />
                  </button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="tw-board-none">{t("teamWork.noVisibleOutput")}</p>
        )}
        {feed.length > feedLimit && (
          <button
            type="button"
            className="tw-more focus-outline"
            onClick={() => setFeedLimit((limit) => limit + 8)}
          >
            {t("teamWork.more")}
          </button>
        )}
      </section>
    </div>
  );
}
