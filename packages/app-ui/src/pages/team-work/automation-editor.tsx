import { useRef, useState } from "react";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { useNav } from "@/router";
import { copy } from "@/features/workspaces/delivery-model";
import { useChannelsForWorkspace } from "@/features/workspaces/hooks";
import { joinedProjectChats } from "@/features/workspaces/project-studio-model";
import { findAgentDirectPair, useDirectPairsList } from "@/features/direct-pairs/hooks";
import { StepEditor, asSteps, type Step } from "@/features/tasks/message-delegation/step-editor";
import { canDispatch } from "@/features/tasks/message-delegation/draft";
import type { Assignment } from "@/features/agents/automation/bot-model";
import {
  buildCommand,
  type Draft,
  type RuleContext,
} from "@/features/agents/automation/automation-model";
import {
  agentName,
  ruleTime,
  useRuleWrite,
  type Team,
} from "@/features/agents/automation/automation-service";

type Props = {
  team: Team;
  project: string;
  projects: readonly { id: string; name: string }[];
  initial?: Assignment;
  reuse?: { channel: string; title: string; steps?: Step[]; checks: string[] };
  example: RuleContext | null;
  executor: string;
  back: () => void;
  done: (scope: string, agent: string) => void;
};
type Timing = "daily" | "weekday" | "hour" | "week" | "event";
export function AutomationEditor({
  team,
  project,
  projects,
  initial,
  reuse,
  example,
  executor,
  back,
  done,
}: Props) {
  const nav = useNav();
  const seed = initial?.rule;
  const [scope, selectScope] = useState(project);
  const personal = !scope;
  const [channel, selectChannel] = useState(
    reuse?.channel ?? example?.channel ?? seed?.conversation ?? "",
  );
  const chats = useChannelsForWorkspace(scope || null, !!scope);
  const pairs = useDirectPairsList();
  const rooms = joinedProjectChats(scope, chats.data ?? []).filter((r) => r.closed_at === null);
  const group = rooms.find((r) => r.id === (channel || rooms[0]?.id));
  const members = useConversationMembers(group?.id ?? null);
  const ids = new Set(members.members.flatMap((m) => (m.kind === "agent" ? [m.agent_id] : [])));
  const participants = team.agents.filter((a) => personal || ids.has(a.id));
  const mine = participants.filter((a) => a.created_by_user_id === team.viewer);
  const [selected, select] = useState(executor);
  const [source, trigger] = useState(example?.source ?? seed?.source ?? "");
  const [steps, change] = useState<Step[]>(() =>
    reuse?.steps?.length
      ? asSteps(reuse.steps)
      : seed?.steps?.length
        ? asSteps(seed.steps)
        : seed?.reviewer && initial
          ? asSteps([
              { agent_id: initial.owner, title: seed.title },
              {
                agent_id: seed.reviewer,
                title: copy("复核交付结果", "Review the result"),
                independent_review: true,
                depends_on: [initial.owner],
              },
            ])
          : [],
  );
  const [timing, setTiming] = useState<Timing>(
    example || seed?.source
      ? "event"
      : seed?.cadence === 3600
        ? "hour"
        : seed?.cadence === 604800
          ? "week"
          : seed?.cron?.endsWith("1-5") || (!seed && personal)
            ? "weekday"
            : "daily",
  );
  const event = timing === "event";
  const calendar = timing === "daily" || timing === "weekday";
  const [clock, setClock] = useState(() => {
    const [min, hour] = seed?.cron?.split(" ") ?? ["00", "09"];
    return (hour ?? "9").padStart(2, "0") + ":" + (min ?? "0").padStart(2, "0");
  });
  const [hour, minute] = clock.split(":").map(Number);
  const timezone = seed?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [title, name] = useState(
    reuse?.title.slice(0, 80) ??
      seed?.title ??
      (example ? copy("提交后复测", "Retest on submission") : ""),
  );
  const [brief, instruct] = useState(
    reuse
      ? [reuse.title, ...reuse.checks.map((text) => "□ " + text)].join("\n")
      : (seed?.instruction ?? ""),
  );
  const [quota, limit] = useState(seed?.quota ?? 10);
  const [key, rekey] = useState(() => crypto.randomUUID());
  const write = useRuleWrite(team.viewer);
  const receipt = useRef<HTMLDivElement>(null);
  const [preview, approve] = useState<{ signature: string; next: number | null } | null>(null);
  const first = steps[0]?.agent_id || selected;
  const owner = first
    ? mine.find((a) => a.id === first)
    : mine.find((a) => !event || a.id !== source);
  const pair =
    owner && personal ? findAgentDirectPair(pairs.data?.direct_pairs ?? [], owner.id) : null;
  const target = personal ? !pair?.read_only && pair?.conversation_id : group?.id;
  const from = participants.find((a) => a.id === source);
  const draft: Draft = {
    key,
    title,
    instruction: brief,
    conversation: target || "",
    quota,
    cadence: event ? 0 : timing === "hour" ? 3600 : timing === "week" ? 604800 : 86400,
    cron: calendar ? minute + " " + hour + " * * " + (timing === "weekday" ? "1-5" : "*") : null,
    timezone: calendar ? timezone : null,
    source: event ? source : null,
    task_number: event
      ? (example?.number ??
        (seed?.source === source && seed.conversation === target ? seed.task_number : null))
      : null,
    steps: steps.map((step) => ({ ...step, title: step.title.trim() })),
  };
  const signature = JSON.stringify([owner?.id, draft]);
  const checked = preview?.signature === signature;
  const valid =
    !!owner &&
    !!target &&
    (!reuse || target === reuse.channel) &&
    !!title.trim() &&
    !!brief.trim() &&
    brief.length <= (event ? 300 : 500) &&
    quota >= 1 &&
    quota <= 30 &&
    Number.isInteger(quota) &&
    (!calendar || !!clock) &&
    (!event || (!personal && !!from && from.id !== owner.id)) &&
    (!steps.length || (!personal && canDispatch(steps, new Set(mine.map((a) => a.id))))) &&
    (personal
      ? !pairs.isError
      : members.status === "resolved" && !members.readError && !chats.isError);
  function reset() {
    if (preview || write.isError) {
      approve(null);
      rekey(crypto.randomUUID());
      write.reset();
    }
  }
  function submit() {
    if (!valid || !owner || write.isPending) return;
    write.mutate(
      { agent: owner.id, command: buildCommand(draft, !checked) },
      {
        onSuccess: (result) => {
          if (checked) done(scope, owner.id);
          else {
            approve({ signature, next: result.next });
            requestAnimationFrame(() => receipt.current?.scrollIntoView({ block: "nearest" }));
          }
        },
      },
    );
  }
  const timings: [Timing, string][] = [
    ["weekday", copy("周一至周五", "Weekdays")],
    ["daily", copy("每天", "Daily")],
    ["hour", copy("每小时", "Hourly")],
    ["week", copy("每 7 天", "Every 7 days")],
  ];
  if (!personal) timings.push(["event", copy("提交验收时", "On submission")]);
  const display = personal ? copy("仅我 · 私聊", "Only me · DM") : group?.title;
  return (
    <form
      className="auto-editor auto-card"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onChange={reset}
    >
      <header className="auto-line">
        <h2>{copy("新建自动化", "New automation")}</h2>
        <button type="button" onClick={back} disabled={write.isPending}>
          {t("common.cancel")}
        </button>
      </header>
      {reuse && (
        <div className="auto-preview" role="status">
          <strong>✧ {copy("已从完成的任务生成草稿", "Draft from completed task")}</strong>
          <p>
            {copy(
              "请核对步骤、验收项和接收范围。未复制会话原文、附件和运行记录。",
              "Check steps, requirements and destination. Chat messages, attachments and run logs are excluded.",
            )}
          </p>
        </div>
      )}
      <fieldset disabled={write.isPending}>
        <div className="auto-grid">
          <label>
            {copy("规则名称", "Name")}
            <input
              required
              value={title}
              maxLength={80}
              placeholder={
                personal
                  ? copy("例如，晨间待办", "Morning briefing")
                  : copy("例如，版本发布检查", "Release checks")
              }
              onChange={(e) => name(e.target.value)}
            />
          </label>
          <label>
            {copy("执行范围", "Scope")}
            <select
              value={scope}
              disabled={!!example || !!reuse}
              onChange={(e) => {
                const id = e.target.value;
                selectScope(id);
                selectChannel("");
                trigger("");
                select("");
                change([]);
                if (!id && event) setTiming("weekday");
              }}
            >
              <option value="">{copy("个人 · 私聊", "Personal · DM")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {!personal && (
            <label>
              {copy("项目群聊", "Group chat")}
              <select
                value={group?.id ?? ""}
                disabled={!!example || !!reuse}
                onChange={(e) => {
                  selectChannel(e.target.value);
                  trigger("");
                  select("");
                  change([]);
                }}
              >
                {!group && (
                  <option value="">
                    {chats.isPending ? t("common.loading") : t("teamWork.selectRoom")}
                  </option>
                )}
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!steps.length && (
            <label>
              {copy("执行 Agent", "Agent")}
              <select
                disabled={!!reuse && personal}
                value={owner?.id ?? ""}
                onChange={(e) => select(e.target.value)}
              >
                {!owner && <option value="">{t("teamWork.pickAgent")}</option>}
                {mine.map((a) => (
                  <option key={a.id} value={a.id}>
                    {agentName(a)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {copy("触发条件", "Trigger")}
            <select
              value={timing}
              disabled={!!example}
              onChange={(e) => setTiming(e.target.value as Timing)}
            >
              {timings.map(([id, text]) => (
                <option key={id} value={id}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          {event && (
            <label>
              {copy("谁提交验收", "Submitted by")}
              {example ? " · #" + example.number : ""}
              <select value={source} disabled={!!example} onChange={(e) => trigger(e.target.value)}>
                <option value="">{t("teamWork.pickAgent")}</option>
                {participants.map((a) => (
                  <option disabled={a.id === owner?.id} key={a.id} value={a.id}>
                    {agentName(a)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {calendar && (
            <label>
              {copy("触发时间", "Time")} · {timezone}
              <input
                required
                type="time"
                value={clock}
                onChange={(e) => setClock(e.target.value)}
              />
            </label>
          )}
          <label>
            {copy("最多执行次数", "Maximum runs")} · 1–30
            <input
              type="number"
              min={1}
              max={30}
              value={quota || ""}
              onChange={(e) => limit(Number(e.target.value))}
            />
          </label>
        </div>
        {personal && owner && !pair && !pairs.isPending && (
          <p className="auto-help">
            {copy("该 Agent 还没有可用私聊。", "This agent has no active DM.")}
            <button
              type="button"
              onClick={() => nav.toDirectDraft({ kind: "agent", id: owner.id })}
            >
              {copy("发起私聊", "Start a DM")} ↗
            </button>
          </p>
        )}
        {personal && pair?.read_only && <p role="alert">{t("agents.conversationUnavailable")}</p>}
        {!personal && !chats.isPending && !rooms.length && (
          <p role="status">{t("teamWork.noRoom")}</p>
        )}
        {group && members.status === "resolved" && !mine.length && (
          <p role="status">{t("teamWork.noOwner")}</p>
        )}
        {((chats.isError && !personal) || members.readError || (pairs.isError && personal)) && (
          <p role="alert">{t("teamWork.readFailure")}</p>
        )}
        <label className="auto-instruction">
          {copy("执行说明", "Instructions")}
          <textarea
            value={brief}
            rows={3}
            maxLength={event ? 300 : 500}
            required
            placeholder={
              personal
                ? copy(
                    "整理我今天的待办，按优先级列出前三项。",
                    "List my three highest priorities for today.",
                  )
                : copy(
                    "说明目标、交付物和验收标准。",
                    "Describe the goal, output and acceptance criteria.",
                  )
            }
            onChange={(e) => instruct(e.target.value)}
          />
        </label>
        {!personal && (
          <div className="auto-line">
            <strong>{copy("执行方式", "Execution")}</strong>
            <div className="auto-tabs">
              <button
                type="button"
                aria-pressed={!steps.length}
                onClick={() => {
                  select(owner?.id ?? "");
                  change([]);
                }}
              >
                {copy("单人执行", "Single agent")}
              </button>
              <button
                type="button"
                aria-pressed={!!steps.length}
                disabled={!owner && !steps.length}
                onClick={() => {
                  if (!steps.length && owner) change(asSteps([{ agent_id: owner.id, title }]));
                }}
              >
                {copy("按步骤协作", "Steps")}
              </button>
            </div>
          </div>
        )}
        {!!steps.length && (
          <StepEditor
            agents={mine}
            steps={steps}
            onChange={(next) => {
              reset();
              change(next);
            }}
          />
        )}
        {initial && seed && (
          <details className="auto-comparison">
            <summary>{copy("对照原规则与本次草稿", "Compare source rule and draft")}</summary>
            <table>
              <thead>
                <tr>
                  <th />
                  <th>{copy("原规则", "Original")}</th>
                  <th>{copy("本次草稿", "Draft")}</th>
                </tr>
              </thead>
              <tbody>
                {[
                  [
                    copy("执行者", "Executor"),
                    (seed.steps?.length ? seed.steps.map((s) => s.agent_id) : [initial.owner])
                      .map((id) => team.agents.find((a) => a.id === id))
                      .map((a) => (a ? agentName(a) : t("teamWork.ownerUnavailable")))
                      .join(" → "),
                    (steps.length ? steps.map((s) => s.agent_id) : [owner?.id])
                      .map((id) => mine.find((a) => a.id === id))
                      .map((a) => (a ? agentName(a) : t("teamWork.ownerUnavailable")))
                      .join(" → "),
                  ],
                  [
                    copy("接收范围", "Destination"),
                    seed.workspace
                      ? seed.channel || seed.conversation
                      : copy("仅我 · 私聊", "Only me · DM"),
                    display,
                  ],
                  [copy("输入", "Input"), seed.instruction || "—", brief || "—"],
                  [
                    copy("步骤", "Steps"),
                    seed.steps?.map((s) => s.title).join(" → ") || "—",
                    steps.map((s) => s.title).join(" → ") || "—",
                  ],
                ].map(([k, before, after]) => (
                  <tr key={k} data-changed={before !== after}>
                    <th>{k}</th>
                    <td>{before}</td>
                    <td>{after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
        {checked && valid && (
          <div ref={receipt} role="status" className="auto-preview">
            <strong>✦ {t("teamWork.previewed")}</strong>
            <p>
              {event
                ? agentName(from!) + " · " + copy("提交验收时", "On submission")
                : preview?.next
                  ? ruleTime(preview.next)
                  : ""}{" "}
              →{" "}
              {steps.length
                ? copy(steps.length + " 个步骤", steps.length + " steps")
                : agentName(owner!)}{" "}
              → {display}
            </p>
            {!event && (
              <p>
                {copy("时区", "Time zone")} ·{" "}
                {calendar ? timezone : Intl.DateTimeFormat().resolvedOptions().timeZone} ·{" "}
                {copy("执行时需要主机在线", "Execution requires an online host")}
              </p>
            )}
            <p>
              {copy(
                "仅向上述会话投递，最多执行 ",
                "Deliver only to this conversation. Maximum runs ",
              )}
              {quota}
              {copy(" 次。", "")}
            </p>
          </div>
        )}
        {write.isError && <p role="alert">{t("teamWork.ruleRetry")}</p>}
        <footer className="auto-line">
          <small>
            {checked
              ? copy("启用后等待触发", "Waits for the trigger once enabled")
              : copy(
                  "检查权限和时间，不执行任务或发送消息。",
                  "Check access and timing without running or sending.",
                )}
          </small>
          <Button
            className="automation-primary"
            variant="primary"
            type="submit"
            disabled={!valid || write.isPending}
          >
            {write.isPending
              ? t("common.loading")
              : checked
                ? copy("启用自动化", "Enable automation")
                : copy("检查配置", "Check settings")}
          </Button>
        </footer>
      </fieldset>
    </form>
  );
}
