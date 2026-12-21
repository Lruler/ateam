import { useState } from "react";
import { useNav } from "@/router";
import { studioTaskUrl } from "@/navigation/project-studio";
import { useLocalPreview } from "../local-preview/local-preview-context";
import { copy, intervals, stamp, statusName } from "./delivery-model";
import type { ProjectDelivery, DeliveryEvent } from "./delivery-types";

export function actionName(kind: DeliveryEvent["kind"]) {
  return {
    task_create: copy("创建任务", "Created"),
    task_claim: copy("认领", "Claimed"),
    task_assign: copy("派工", "Assigned"),
    task_unclaim: copy("取消认领", "Unclaimed"),
    task_status: copy("更新状态", "Status"),
    task_edit: copy("编辑", "Edited"),
    delivered: copy("已送达", "Delivered"),
    failed: copy("投递失败", "Failed"),
    report: copy("提交报告", "Reported"),
    accepted: copy("验收通过", "Accepted"),
    returned: copy("退回修改", "Returned"),
    stopped: copy("已停止", "Stopped"),
    continued: copy("继续执行", "Continued"),
    reassigned: copy("已改派", "Reassigned"),
  }[kind];
}

export function Progress({
  project,
  items,
  jump,
  compact = false,
}: {
  project: string;
  items: ProjectDelivery[];
  jump: (d: ProjectDelivery, id?: string | null) => void;
  compact?: boolean;
}) {
  const nav = useNav(),
    preview = useLocalPreview();
  const [filter, pick] = useState<string>();
  const events = items
    .flatMap((d) => d.events.map((e) => ({ e, d })))
    .sort((a, b) => a.e.at - b.e.at);
  const first = events[0]?.e.at ?? 0,
    last = events.at(-1)?.e.at ?? first;
  const x = (at: number) => (100 * (at - first)) / Math.max(1, last - first);
  const tasks = items.flatMap((d) => d.tasks);
  const rows = filter ? events.filter(({ e }) => e.task_id === filter) : events;
  return (
    <section className="dl-time">
      <div className="dl-axis">
        <span>{copy("成员 / 任务", "Agent / task")}</span>
        <span>{first ? stamp(first, true) : "—"}</span>
        <span>{last ? stamp(last, true) : "—"}</span>
      </div>
      {tasks.map((a) => {
        const entries = events.filter(({ e }) => e.task_id === a.id).map(({ e }) => e);
        const exec =
          preview?.workspace?.projectId === project
            ? preview.workspace.executions.find((w) => w.taskId === a.id)
            : undefined;
        return (
          <div key={a.id} className="dl-lane">
            <button
              title={a.title}
              aria-pressed={filter === a.id}
              onClick={() => pick(filter === a.id ? undefined : a.id)}
            >
              <strong>{a.agent_name || copy("待分配", "Unassigned")}</strong>
              <small>
                #{a.number} ·{" "}
                {a.stage === "verify"
                  ? copy("复核", "Verify")
                  : a.stage === "work"
                    ? copy("执行", "Work")
                    : statusName(a.status)}
              </small>
            </button>
            <button
              className="dl-track"
              aria-label={a.title}
              onClick={() => pick(filter === a.id ? undefined : a.id)}
            >
              {intervals(entries).map((s, i) => (
                <i
                  key={i}
                  data-span={s.kind}
                  title={
                    stamp(s.from) +
                    " – " +
                    (s.to ? stamp(s.to) : copy("结束时间未知", "End unknown"))
                  }
                  style={{ left: x(s.from) + "%", width: s.to ? x(s.to) - x(s.from) + "%" : 3 }}
                />
              ))}
              {entries.map((e) => (
                <b
                  key={e.id}
                  title={stamp(e.at) + " · " + actionName(e.kind)}
                  style={{ left: x(e.at) + "%" }}
                />
              ))}
            </button>
            {!compact && (
              <div className="dl-actions">
                <button onClick={() => nav.go(studioTaskUrl(project, a.id))}>
                  #{a.number} {a.title} ↗
                </button>
                {exec && preview && (
                  <button
                    title={exec.root}
                    onClick={async () => {
                      await preview.selectWorkspace({ executionId: exec.id });
                      preview.showTab("files");
                    }}
                  >
                    {exec.branch ?? copy("执行目录", "Execution folder")} ↗
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {events.length > 0 && (
        <div className="dl-legend">
          <span>{copy("排队", "Queue")}</span>
          <span>{copy("执行", "Work")}</span>
          <span>{copy("待验收", "Review")}</span> ·{" "}
          {copy("圆点为已记录事件", "Dots mark recorded events")}
        </div>
      )}
      {(!compact || filter) && (
        <div className="dl-events">
          {rows.map(({ d, e }) => (
            <button
              key={d.id + e.id}
              onClick={() =>
                e.message_id
                  ? jump(d, e.message_id)
                  : e.task_id
                    ? nav.go(studioTaskUrl(project, e.task_id))
                    : jump(d)
              }
            >
              <time>{stamp(e.at)}</time>
              <span>
                {e.agent_name} {e.task_id && "#" + tasks.find((a) => a.id === e.task_id)?.number}
              </span>
              <strong>
                {e.kind === "task_status" && e.status ? statusName(e.status) : actionName(e.kind)}
              </strong>
            </button>
          ))}
          {!rows.length && <p>{copy("暂无执行事件", "No events")}</p>}
        </div>
      )}
    </section>
  );
}
