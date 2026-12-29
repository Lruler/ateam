import type { GitCommit } from "@ateam/client";
import type { DeliveryEvent, ProjectDelivery } from "./delivery-types";
import { locale, localeTag, t } from "@/lib/i18n";
import { phaseLabels } from "../agents/automation/bot-model";
import { routes } from "@/router";

export const copy = (zh: string, en: string) => (locale === "zh" ? zh : en);
export function stamp(time: number, short = false) {
  return new Date(time).toLocaleString(localeTag, {
    ...(!short && { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
export function origin(item: ProjectDelivery) {
  return item.kind === "bot"
    ? copy("双人委托", "Two-agent")
    : item.kind === "lead"
      ? "Lead"
      : copy("群聊", "Group");
}
export const statusName = (s: string) =>
  ({
    todo: copy("待开始", "To do"),
    in_progress: copy("进行中", "In progress"),
    in_review: copy("待验收", "Review"),
    done: copy("已完成", "Done"),
    closed: copy("已关闭", "Closed"),
  })[s] ?? s;
const botTones = {
  queued: "muted",
  working: "active",
  decision: "review",
  external: "active",
  recovery: "attention",
  review: "review",
  accepted: "done",
  stopped: "muted",
} as const;

export function deliveryState(item: ProjectDelivery) {
  if (item.kind === "bot" && !item.bot) {
    const decision = item.receipts.at(-1)?.kind;
    return decision === "accepted"
      ? { label: copy("已验收", "Accepted"), tone: "done" }
      : {
          label: decision === "stopped" ? copy("已停止", "Stopped") : copy("历史委托", "Archived"),
          tone: "muted",
        };
  }
  if (item.bot) {
    const { phase, stage } = item.bot;
    if (phase === "working" && stage === "verify")
      return { label: copy("复核中", "Verifying"), tone: "review" };
    return { label: t(phaseLabels[phase]), tone: botTones[phase] };
  }
  if (item.tasks.some((a) => a.status === "in_review"))
    return { label: statusName("in_review"), tone: "review" };
  if (item.tasks.some((a) => a.status === "in_progress"))
    return { label: statusName("in_progress"), tone: "active" };
  if (item.tasks.some((a) => a.status === "todo"))
    return { label: statusName("todo"), tone: "muted" };
  if (item.tasks.every((a) => a.status === "closed"))
    return { label: statusName("closed"), tone: "muted" };
  if (item.kind === "lead") {
    if (item.lead?.accepted) return { label: copy("已整体验收", "Accepted"), tone: "done" };
    return item.tasks.every((t) => t.status === "done")
      ? { label: copy("待整体验收", "Final review"), tone: "review" }
      : { label: copy("部分关闭", "Partly closed"), tone: "muted" };
  }
  const accepted = item.tasks.every((a) =>
    item.receipts.some((r) => r.kind === "accepted" && r.task_id === a.id),
  );
  return { label: accepted ? copy("已验收", "Accepted") : statusName("done"), tone: "done" };
}
export function deliveryUrl(project: string, query: Record<string, string> = {}) {
  return routes.project(project) + "?" + new URLSearchParams({ view: "deliveries", ...query });
}
export function newTaskUrl(project: string) {
  return routes.tasks() + "?" + new URLSearchParams({ project, create: "1" });
}

export const matchesCommit = (commit: Pick<GitCommit, "tasks">, ids: Set<string>) =>
  commit.tasks.some((id) => ids.has(id));

// Lanes carry outstanding parents down the topologically ordered log.
// Multiple children referring to one parent converge onto the same lane.
export function traceGraph(commits: Pick<GitCommit, "id" | "parents">[]) {
  const lanes: string[] = [];
  return commits.map(({ id, parents }) => {
    if (!lanes.includes(id)) lanes.push(id);
    const before = lanes.slice(),
      lane = before.indexOf(id);
    lanes.splice(lane, 1);
    let insert = lane;
    for (const p of parents) if (!lanes.includes(p)) lanes.splice(insert++, 0, p);
    const links = before.flatMap((v, from) =>
      (v === id ? parents : [v]).map((p) => ({ from, to: lanes.indexOf(p) })),
    );
    return { lane, links, width: Math.max(before.length, lanes.length) };
  });
}
type Span = { kind: "queue" | "active" | "review"; from: number; to: number | null };
export function intervals(events: Pick<DeliveryEvent, "at" | "kind" | "status">[]) {
  const spans: Span[] = [];
  for (const e of events) {
    let kind: Span["kind"] | null;
    if (
      e.kind === "task_claim" ||
      ((e.kind === "task_create" || e.kind === "returned") && e.status === "in_progress")
    )
      kind = "active";
    else if (e.kind === "task_unclaim" || e.kind === "task_create" || e.kind === "task_assign")
      kind = "queue";
    else if (e.kind === "task_status")
      kind =
        e.status === "in_progress"
          ? "active"
          : e.status === "in_review"
            ? "review"
            : e.status === "todo"
              ? "queue"
              : null;
    else if (["accepted", "stopped", "failed"].includes(e.kind)) kind = null;
    else continue;
    const prev = spans.at(-1);
    if (prev && prev.to === null) {
      if (kind === prev.kind) continue;
      prev.to = e.at;
    }
    if (kind) spans.push({ from: e.at, to: null, kind });
  }
  return spans;
}
// A line diff for two immutable reports. Cap the DP matrix on large documents.
export function compareReport(from: string, to: string) {
  const a = from.split("\n"),
    b = to.split("\n");
  if (a.length * b.length > 400000 || a.length + b.length > 5000) return null;
  const d = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      d[i]![j] = a[i] === b[j] ? 1 + d[i + 1]![j + 1]! : Math.max(d[i]![j + 1]!, d[i + 1]![j]!);
  let i = 0,
    j = 0;
  const out: string[] = [];
  while (i < a.length || j < b.length) {
    if (i < a.length && a[i] === b[j]) {
      out.push("  " + a[i++]);
      j++;
    } else if (j === b.length || (i < a.length && d[i + 1]![j]! >= d[i]![j + 1]!))
      out.push("- " + a[i++]);
    else out.push("+ " + b[j++]);
  }
  return out;
}
