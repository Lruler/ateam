import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import dayjs from "dayjs";
import { ArrowRightIcon } from "@/icons";
import { t } from "@/lib/i18n";
import type { ActivityDisplayItem, ActivityEvent } from "../model/activity-presentation";
import {
  activityCategories,
  activityItemTitle,
  buildActivityOverview,
  eventForActivityItem,
  type ActivityCategory,
  type ActivityRange,
} from "../model/activity-overview";

const ranges = ["turn", "week"] as const;
const labels = {
  context: "agents.overviewContext",
  execution: "agents.overviewExecution",
  tool: "agents.overviewTools",
  output: "agents.overviewOutput",
} as const;

export function AgentActivityOverview({
  events,
  items,
  hasEarlier,
  onOpenItem,
}: {
  events: readonly ActivityEvent[];
  items: readonly ActivityDisplayItem[];
  hasEarlier: boolean;
  onOpenItem: (item: ActivityDisplayItem) => void;
}): JSX.Element {
  const [range, setRange] = useState<ActivityRange>("turn");
  const [selection, setSelection] = useState<{ category: ActivityCategory; key: number } | null>(
    null,
  );
  const titleId = useId();
  const readoutId = useId();
  const readout = useRef<HTMLDivElement>(null);
  const focusReadout = useRef(false);
  useLayoutEffect(() => {
    if (!focusReadout.current) return;
    focusReadout.current = false;
    readout.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [selection]);
  const { columns, count } = useMemo(
    () => buildActivityOverview(events, items, range),
    [events, items, range],
  );
  const selectedColumn = selection ? columns.find(({ key }) => key === selection.key) : undefined;
  const selectedItems =
    selection && selectedColumn ? selectedColumn.events[selection.category] : [];

  return (
    <section className="agent-activity-overview" aria-labelledby={titleId}>
      <header className="agent-activity-overview-heading">
        <div className="agent-activity-heading-label">
          <h2 id={titleId}>{t("agents.activityDistribution")}</h2>
          <span>
            {t(hasEarlier ? "agents.activityOverviewLoadedCount" : "agents.activityOverviewCount", {
              count,
            })}
          </span>
        </div>
        <div className="agent-activity-ranges" role="group" aria-label={t("agents.activityRange")}>
          {ranges.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={range === item}
              onClick={() => {
                setRange(item);
                setSelection(null);
              }}
            >
              {t(item === "turn" ? "agents.activityCurrentTurn" : "agents.activityLastWeek")}
            </button>
          ))}
        </div>
      </header>
      {columns.length > 0 ? (
        <div
          className="agent-activity-matrix"
          style={{ "--activity-columns": columns.length } as CSSProperties}
        >
          {activityCategories.map((category) => (
            <div className="agent-activity-matrix-row" key={category}>
              <span>{t(labels[category])}</span>
              {columns.map((column) => {
                const count = column.events[category].length;
                const selected = selection?.key === column.key && selection.category === category;
                const description = t("agents.activityPoint", {
                  category: t(labels[category]),
                  time: column.title,
                  count,
                });
                return (
                  <button
                    key={column.key}
                    type="button"
                    className="agent-activity-point"
                    aria-pressed={selected}
                    aria-label={description}
                    aria-controls={readoutId}
                    title={description}
                    data-count={Math.min(count, 4)}
                    onClick={(event) => {
                      focusReadout.current = event.detail === 0 && !selected && count > 0;
                      setSelection(selected ? null : { category, key: column.key });
                    }}
                  >
                    <span aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          ))}
          <div className="agent-activity-matrix-row agent-activity-axis" aria-hidden="true">
            <span />
            {columns.map(({ key, label }) => (
              <time key={key}>{label}</time>
            ))}
          </div>
        </div>
      ) : null}
      <div ref={readout} id={readoutId} aria-live="polite">
        {selection && selectedColumn ? (
          <div className="agent-activity-readout">
            <div className="agent-activity-readout-label">
              <strong>
                {t(labels[selection.category])} · {selectedColumn.title}
              </strong>
              <span>{t("agents.activityOverviewCount", { count: selectedItems.length })}</span>
            </div>
            {selectedItems.length ? (
              <ul>
                {selectedItems.map((item) => {
                  const event = eventForActivityItem(item);
                  return (
                    <li key={item.key}>
                      <time>{dayjs(event.created_at).format("HH:mm:ss")}</time>
                      <button type="button" onClick={() => onOpenItem(item)}>
                        <span>{activityItemTitle(item) || t(labels[selection.category])}</span>
                        <ArrowRightIcon className="size-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p>
                {t(
                  hasEarlier
                    ? "agents.activityNoLoadedEventsInBucket"
                    : "agents.activityNoEventsInBucket",
                )}
              </p>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
