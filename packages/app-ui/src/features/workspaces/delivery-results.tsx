import { Markdown } from "../messages/components/markdown";
import { api } from "@/lib/api";
import { useMutation } from "@tanstack/react-query";
import { clusterMessagesKey, messagesKey } from "../channels/message-cache-core";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { routes, useNav } from "@/router";
import { studioTaskUrl } from "@/navigation/project-studio";
import { getCurrentUserId } from "../session/current-user";
import { useRuleWrite } from "../agents/automation/automation-service";
import { useLocalPreview } from "../local-preview/local-preview-context";
import { copy, compareReport, stamp } from "./delivery-model";
import { actionName } from "./delivery-progress";
import { Diff } from "./delivery-history";
import type { ProjectDelivery, DeliveryReport } from "./delivery-types";

export function Review({ project, item }: { project: string; item: ProjectDelivery }) {
  const b = item.bot,
    nav = useNav();
  const client = useQueryClient();
  const [note, set] = useState<string | null>(null);
  const write = useRuleWrite(getCurrentUserId() ?? "");
  const acceptLead = useMutation({
    mutationFn: async (evidence: string) =>
      api("/api/projects/" + encodeURIComponent(project) + "/deliveries/accept", {
        method: "POST",
        body: JSON.stringify({ id: item.id, evidence }),
      }),
    onSettled: async () => {
      void client.invalidateQueries({ queryKey: messagesKey(item.channel_id) });
      if (item.thread_root_id)
        void client.invalidateQueries({
          queryKey: clusterMessagesKey(item.channel_id, item.thread_root_id),
        });
      await client.invalidateQueries({ queryKey: ["workspaces", project, "deliveries"] });
    },
    retry: false,
  });
  if (!b)
    return (
      <div className="dl-actions">
        {item.lead?.evidence && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => acceptLead.mutate(item.lead!.evidence!)}
            disabled={acceptLead.isPending}
          >
            {copy("验收整体交付", "Accept all deliverables")}
          </Button>
        )}
        {acceptLead.isError && (
          <p role="alert">
            {copy("验收未成功，请核对最新交付", "Review the latest reports and try again")}
          </p>
        )}
        {item.tasks
          .filter((a) => a.status === "in_review")
          .map((a) => (
            <Button
              variant="primary"
              key={a.id}
              size="sm"
              onClick={() => nav.go(studioTaskUrl(project, a.id))}
            >
              {copy("验收任务", "Review task")} #{a.number} ↗
            </Button>
          ))}
      </div>
    );
  if (!b.can_resolve || b.phase === "stopped" || b.phase === "accepted") return null;
  function decide(choice: "accept" | "return" | "continue") {
    if (!b || write.isPending) return;
    if (
      choice === "continue"
        ? !["decision", "external", "recovery"].includes(b.phase)
        : (choice === "accept" && !b.evidence) || b.phase !== "review"
    )
      return;
    write.mutate(
      {
        agent: b.owner,
        command: {
          action: "resolve",
          id: b.id,
          revision: b.revision,
          evidence: b.evidence,
          choice,
          note: choice === "accept" ? "" : note?.trim(),
        },
      },
      {
        onSettled: () => {
          void client.invalidateQueries({ queryKey: ["workspaces", project, "deliveries"] });
        },
      },
    );
  }
  return (
    <div className="dl-actions">
      {["decision", "external", "recovery"].includes(b.phase) &&
        (note === null ? (
          <Button size="sm" variant="primary" onClick={() => set("")}>
            {copy("继续执行", "Continue")}
          </Button>
        ) : (
          <>
            <textarea
              autoFocus
              placeholder={copy("补充要求（可选）", "Optional instructions")}
              maxLength={240}
              value={note}
              onChange={(e) => set(e.target.value)}
            />
            <Button size="sm" variant="outline" onClick={() => set(null)}>
              {copy("取消", "Cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={write.isPending}
              onClick={() => decide("continue")}
            >
              {copy("继续本轮", "Resume")}
            </Button>
          </>
        ))}
      {b.phase === "review" &&
        (note !== null ? (
          <>
            <textarea
              autoFocus
              placeholder={copy("给执行人的修改要求", "Changes requested")}
              maxLength={240}
              value={note}
              onChange={(e) => set(e.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={write.isPending}
              onClick={() => set(null)}
            >
              {copy("取消", "Cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={write.isPending || !note.trim()}
              onClick={() => decide("return")}
            >
              {copy("提交退回", "Request changes")}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={write.isPending || !b.evidence}
              onClick={() => decide("accept")}
            >
              {b.evidence
                ? copy("验收本轮", "Accept delivery") +
                  " · " +
                  item.reports
                    .slice(-2)
                    .map((r) => "v" + r.version)
                    .join(" + ")
                : copy("证据已失效", "Evidence expired")}
            </Button>
            <Button size="sm" variant="outline" disabled={write.isPending} onClick={() => set("")}>
              {copy("退回修改", "Return")}
            </Button>
          </>
        ))}
      <button
        onClick={() =>
          nav.go(
            routes.work() +
              "?" +
              new URLSearchParams({ project, view: "rules", run: b.id, executor: b.owner }),
          )
        }
      >
        {copy("管理委托", "Manage assignment")} ↗
      </button>
      {write.isError && (
        <p role="alert">
          {copy(
            "提交未成功，请核对最新报告与操作权限",
            "Could not submit. Check the latest reports and access.",
          )}
        </p>
      )}
    </div>
  );
}

export function Results({
  item,
  jump,
  reviewProject,
  compact = false,
}: {
  item: ProjectDelivery;
  jump: (id: string) => void;
  reviewProject?: string;
  compact?: boolean;
}) {
  const preview = useLocalPreview();
  const [selected, choose] = useState<string>(),
    [diff, toggle] = useState(false);
  const reports = item.reports;
  const heading = (r: DeliveryReport) =>
    r.stage === "verify"
      ? copy("复核", "Verification")
      : r.stage === "work"
        ? copy("执行", "Execution")
        : copy("报告", "Report");
  const current = reports.find((r) => r.message_id === selected) ?? reports.at(-1);
  const previous = current
    ? reports
        .slice(0, reports.indexOf(current))
        .reverse()
        .find((r) => r.stage === current.stage && (!!r.stage || r.task_id === current.task_id))
    : null;
  const lines = diff && previous && current ? compareReport(previous.text, current.text) : null;
  const approved = (r: DeliveryReport) =>
    item.receipts.some((a) => a.kind === "accepted" && a.report_message_ids.includes(r.message_id));
  const review = reviewProject ? (
    <Review
      key={JSON.stringify([item.id, item.bot?.revision, item.bot?.evidence, item.lead?.evidence])}
      item={item}
      project={reviewProject}
    />
  ) : null;
  if (!current)
    return (
      <>
        <p className="dl-dim">{copy("尚未提交产物", "No reports yet")}</p>
        {review}
      </>
    );
  return (
    <>
      <div className="dl-reports">
        {(compact ? reports.slice(-2) : reports).map((r) => (
          <button
            key={r.message_id}
            aria-pressed={(!compact || !!selected) && r === current}
            onClick={() => {
              choose(r.message_id);
              toggle(false);
            }}
          >
            <small>
              {heading(r)} · v{r.version} · {r.agent_name}{" "}
              {approved(r) && copy("✓ 已验收", "✓ Accepted")}
            </small>
            <strong>
              {r.text
                .split("\n")
                .map((line) => line.replace(/^[#*\s]+|[*\s]+$/g, ""))
                .find((line) => line.length > 0 && !["直接执行", "深度交互"].includes(line))
                ?.replace(/[`*]/g, "")
                .slice(0, 140) ||
                r.attachments[0]?.filename ||
                heading(r)}
            </strong>
            <small>{stamp(r.at)}</small>
          </button>
        ))}
      </div>
      {(!compact || selected) && (
        <div className="dl-report">
          <div className="dl-actions">
            <strong>
              {heading(current)} · v{current.version}
            </strong>
            <code title={current.fingerprint}>SHA256 {current.fingerprint.slice(0, 8)}</code>
            {previous && (
              <button aria-pressed={diff} onClick={() => toggle(!diff)}>
                {copy("对比", "Compare")} v{previous.version}
              </button>
            )}
            <button onClick={() => jump(current.message_id)}>
              {copy("报告原文", "Original")} ↗
            </button>
          </div>
          {lines ? (
            <Diff lines={lines} />
          ) : (
            <>
              {diff && previous && <pre>{previous.text}</pre>}
              <div className="mt-3">
                <Markdown content={current.text} />
              </div>
            </>
          )}
          <div className="dl-actions">
            {current.attachments.map((a) => (
              <button
                key={a.id}
                disabled={"available" in a && !a.available}
                onClick={(e) =>
                  preview ? preview.openAttachment(a, e.currentTarget) : jump(current.message_id)
                }
              >
                {a.filename} · v{a.revision}{" "}
                {"available" in a && !a.available ? copy("版本已失效", "Version unavailable") : "↗"}
              </button>
            ))}
          </div>
        </div>
      )}
      {review &&
        (current === reports.at(-1) ? (
          review
        ) : (
          <button
            className="dl-link"
            onClick={() => {
              choose(undefined);
              toggle(false);
            }}
          >
            {copy("返回最新报告", "Latest report")} · v{reports.at(-1)?.version}
          </button>
        ))}
    </>
  );
}
export function Receipts({ item, jump }: { item: ProjectDelivery; jump: (id: string) => void }) {
  return (
    <>
      {item.receipts.map((r, i) => (
        <div className="dl-actions dl-receipt" key={i}>
          <strong>{actionName(r.kind)}</strong>
          {item.reports
            .filter((report) => r.report_message_ids.includes(report.message_id))
            .map((report) => (
              <button key={report.message_id} onClick={() => jump(report.message_id)}>
                v{report.version} · {report.agent_name}
              </button>
            ))}
          <time>{stamp(r.at)}</time>
          {r.message_id && (
            <button onClick={() => jump(r.message_id!)}>{copy("查看回执", "Receipt")} ↗</button>
          )}
        </div>
      ))}
    </>
  );
}
