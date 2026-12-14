import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ProjectWork } from "@ateam/shared";
import { ArrowUpRightIcon } from "@/icons";
import { t, useLocale } from "@/lib/i18n";
import {
  executionBuckets,
  groupExecutionActivity,
  type ExecutionActivity,
  type ExecutionBucket,
  type ExecutionRange,
} from "./execution-activity-model";
import type { MemberWork, WorkEvidence } from "./team-work-model";
import "./execution-activity.css";

function activityLabel(activity: ExecutionActivity) {
  const { kind, event } = activity;
  if (kind === "task") {
    return { label: t(`projects.${event.kind}`), title: `#${event.number} ${event.title}` };
  }
  return event.kind === "file"
    ? { label: t(`projects.change_${event.record.kind}`), title: event.record.path }
    : { label: t("projects.timelineCommit"), title: event.record.title };
}

function hourLabel(hour: number) {
  return String(hour).padStart(2, "0") + ":00";
}

export function ExecutionActivityChart({
  rows,
  work,
  openTask,
  openEvidence,
}: {
  rows: readonly MemberWork[];
  work: ProjectWork;
  openTask: (id: string) => void;
  openEvidence: (entry: WorkEvidence) => void;
}) {
  const language = useLocale();
  const dayLabel = useMemo(
    () => new Intl.DateTimeFormat(language, { month: "numeric", day: "numeric" }),
    [language],
  );
  const timeLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    [language],
  );
  const labelId = useId();
  const detailsId = useId();
  const [range, setRange] = useState<ExecutionRange>("today");
  const [selected, setSelected] = useState<{ agent: string; start: number }>();
  const details = useRef<HTMLDivElement>(null);
  const focusDetails = useRef(false);
  useLayoutEffect(() => {
    if (!focusDetails.current) return;
    focusDetails.current = false;
    details.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [selected]);
  const calendarDay = new Date().setHours(0, 0, 0, 0);
  const buckets = useMemo(() => executionBuckets(range, calendarDay), [range, calendarDay]);
  const series = useMemo(
    () =>
      groupExecutionActivity(
        rows.map((row) => row.agent.id),
        work,
        buckets,
      ),
    [rows, work, buckets],
  );
  const column = buckets.findIndex((bucket) => bucket.start === selected?.start);
  const chosenBucket = buckets[column];
  const member = rows.find((row) => row.agent.id === selected?.agent);
  const selectedEvents = member && chosenBucket ? series.get(member.agent.id)?.[column] : undefined;
  const eventsCount = [...series.values()].reduce(
    (total, cells) => cells.reduce((count, events) => count + events.length, total),
    0,
  );
  const period = (bucket: ExecutionBucket) => {
    return bucket.hour === undefined
      ? dayLabel.format(bucket.start)
      : hourLabel(bucket.hour) + "–" + hourLabel(bucket.hour + 4);
  };
  const activate = (activity: ExecutionActivity) => {
    if (activity.kind === "task") openTask(activity.event.task_id);
    else openEvidence(activity.event);
  };

  return (
    <section className="execution-activity" aria-labelledby={labelId}>
      <header className="execution-activity-head">
        <div className="execution-activity-title">
          <h2 id={labelId}>{t("teamWork.executionActivity")}</h2>
          <span title={work.has_more_changes ? t("teamWork.boardWindowLimited") : undefined}>
            {t(work.has_more_changes ? "teamWork.activityLoaded" : "teamWork.activityRecords", {
              count: eventsCount,
            })}
          </span>
        </div>
        <div
          role="group"
          aria-label={t("teamWork.activityRange")}
          className="execution-activity-range"
        >
          {(["today", "week"] as const).map((key) => (
            <button
              type="button"
              className="focus-outline"
              key={key}
              aria-pressed={range === key}
              onClick={() => {
                setRange(key);
                setSelected(undefined);
              }}
            >
              {t(key === "today" ? "teamWork.activityToday" : "teamWork.activityWeek")}
            </button>
          ))}
        </div>
      </header>
      <div className="execution-activity-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col" aria-label={t("teamWork.roster")} />
              {buckets.map((bucket) => (
                <th scope="col" key={bucket.start}>
                  {bucket.hour === undefined ? period(bucket) : hourLabel(bucket.hour)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ agent, name }) => (
              <tr key={agent.id}>
                <th scope="row" title={name}>
                  <span dir="auto">{name}</span>
                </th>
                {buckets.map((bucket, index) => {
                  const events = series.get(agent.id)?.[index] ?? [];
                  const { start } = bucket;
                  const picked = selected?.agent === agent.id && selected.start === start;
                  const label = t("teamWork.activityCell", {
                    name,
                    period: period(bucket),
                    count: events.length,
                  });
                  return (
                    <td key={start}>
                      <button
                        type="button"
                        className="focus-outline"
                        aria-label={label}
                        title={label}
                        data-level={Math.min(4, events.length)}
                        aria-pressed={picked}
                        aria-controls={detailsId}
                        onClick={(event) => {
                          focusDetails.current = event.detail === 0 && !picked && events.length > 0;
                          setSelected(picked ? undefined : { agent: agent.id, start });
                        }}
                      >
                        {events.length || <span aria-hidden>·</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div ref={details} id={detailsId} className="execution-activity-details" aria-live="polite">
        {member && chosenBucket && selectedEvents && (
          <>
            <h3>
              {member.name} · {period(chosenBucket)}
            </h3>
            {selectedEvents.length ? (
              <ul>
                {selectedEvents.map((activity) => {
                  const { title, label } = activityLabel(activity);
                  return (
                    <li key={activity.kind + ":" + activity.key}>
                      <time dateTime={new Date(activity.at).toISOString()}>
                        {timeLabel.format(activity.at)}
                      </time>
                      <span>{label}</span>
                      <button
                        type="button"
                        className="focus-outline"
                        onClick={() => activate(activity)}
                      >
                        <strong dir="auto">{title}</strong>
                        <ArrowUpRightIcon aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>
                {t(
                  work.has_more_changes ? "teamWork.activityLoadedEmpty" : "teamWork.activityEmpty",
                )}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
