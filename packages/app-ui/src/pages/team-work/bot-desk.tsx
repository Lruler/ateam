import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useBotIndex } from "@/features/agents/automation/use-bot-index";
import type { AgentDto } from "@ateam/shared";
import { t } from "@/lib/i18n";

import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { Button } from "@/components/ui/button";
import { ArrowRightIcon, PlusIcon, RepeatIcon } from "@/icons";
import { useNav } from "@/router";
import { deliveryUrl, copy as translate } from "@/features/workspaces/delivery-model";
import { studioTaskUrl } from "@/navigation/project-studio";
import { playMagicMoment } from "@/features/tasks/message-delegation/magic-moment";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { Pick, Portrait } from "./flow-parts";
import {
  agentName,
  ruleTime,
  useRuleWrite,
  type Team,
} from "@/features/agents/automation/automation-service";
import { triggers, type Draft } from "@/features/agents/automation/automation-model";
import {
  actionLabels,
  availableActions,
  commission,
  phaseLabels,
  type Assignment,
  type Choice,
  type Run,
} from "@/features/agents/automation/bot-model";
import "./bot-desk.css";

type Jump = (target: MessageJumpTarget) => boolean;
function actors(team: Team, agents: AgentDto[]) {
  return agents.map((a) => ({
    id: a.id,
    title: agentName(a),
    icon: <Portrait agent={a} avatars={team.avatars} />,
  }));
}
function Edit({
  team,
  executor,
  copy,
  close,
  done,
}: {
  team: Team;
  executor?: string;
  copy?: Assignment;
  close?: () => void;
  done: () => void;
}) {
  const source = copy?.rule;
  const initialRoom = new URLSearchParams(useLocation().search).get("commissionRoom");
  const [roomId, setRoom] = useState(
    source?.conversation ??
      team.rooms.find((r) => r.id === initialRoom)?.id ??
      team.rooms[0]?.id ??
      "",
  );
  const room = team.rooms.find((r) => r.id === roomId);
  const roster = useConversationMembers(room?.id ?? null);
  const ids = new Set(roster.members.flatMap((m) => (m.kind === "agent" ? [m.agent_id] : [])));
  const present = team.agents.filter((a) => ids.has(a.id));
  const mine = present.filter((a) => a.created_by_user_id === team.viewer);
  const [worker, assign] = useState(copy?.owner || executor || "");
  const [reviewer, verify] = useState(source?.reviewer ?? "");
  const [trigger, choose] = useState(source?.source ?? source?.reviewer ?? "");
  const [wholeRoom, broaden] = useState(false);
  const [instruction, describe] = useState(source?.instruction ?? "");
  const [cadence, time] = useState(source ? (source.once_only ? 86400 : source.cadence) : -1);
  const [quota, limit] = useState(source?.quota ?? 3);
  const first = worker ? mine.find((a) => a.id === worker) : mine[0];
  const second = reviewer
    ? mine.find((a) => a.id === reviewer)
    : mine.find((a) => a.id !== first?.id);
  const from = present.find((a) => a.id === trigger && a.id !== first?.id);
  const options = [[-1, "teamWork.botOnce"], ...triggers] as const;
  const triggerItems = options.map(([id, label]) => ({
    id: String(id),
    title: t(id === 0 ? "teamWork.botDeliveryEvent" : label),
  }));
  const [approved, approve] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const write = useRuleWrite(team.viewer);
  const last = copy?.runs[0];
  const scopedNumber =
    roomId === source?.conversation && from
      ? (source.source === from.id && source.task_number) ||
        [...(last?.attempts ?? [])].reverse().find((a) => a.agent === from.id)?.number ||
        null
      : null;
  const draft: Draft = {
    key,
    conversation: roomId,
    instruction,
    title: Array.from(instruction.trim().split("\n")[0] ?? "")
      .slice(0, 32)
      .join(""),
    cadence,
    quota,
    source: from?.id ?? null,
    task_number: wholeRoom ? null : scopedNumber,
  };
  const fingerprint = JSON.stringify([
    draft,
    first?.id,
    second?.id,
    first?.host_id,
    second?.host_id,
  ]);
  const ready = approved === fingerprint;
  const can =
    !!room &&
    !!first &&
    !!second &&
    first.id !== second.id &&
    !!draft.title &&
    roster.status === "resolved" &&
    !roster.readError &&
    (cadence !== 0 || !!from);
  function reset() {
    approve(null);
    setKey(crypto.randomUUID());
    write.reset();
  }
  const at = useRef<HTMLDivElement>(null);
  const submit = async () => {
    if (!can || !first || !second || write.isPending) return;
    try {
      await write.mutateAsync({ agent: first.id, command: commission(draft, second.id, !ready) });
      if (!at.current) return;
      if (ready) {
        playMagicMoment(at.current, "finish");
        done();
      } else approve(fingerprint);
    } catch {
      approve(null);
    }
  };
  const pick = (
    agent: AgentDto | undefined,
    role: string,
    onPick: (id: string) => void,
    choices: AgentDto[],
  ) => (
    <Pick
      label={role}
      className="bt-chip"
      value={agent?.id ?? ""}
      choices={actors(team, choices)}
      disabled={write.isPending}
      onPick={(id) => {
        reset();
        onPick(id);
      }}
    >
      {agent && <Portrait agent={agent} avatars={team.avatars} />}
      {agent ? agentName(agent) : role}
    </Pick>
  );
  return (
    <div ref={at} className="bt-edit">
      <div className="bt-row bt-between">
        <strong>
          <span className="bt-star">✦</span> {t("teamWork.botLead")}
        </strong>
        {close && (
          <button className="bt-link" disabled={write.isPending} onClick={close}>
            {t("common.cancel")}
          </button>
        )}
      </div>
      <div className="bt-row">
        <Pick
          className="bt-chip"
          label={t("teamWork.botRoom")}
          value={roomId}
          choices={team.rooms}
          disabled={write.isPending}
          onPick={(id) => {
            reset();
            setRoom(id);
            assign("");
            verify("");
            choose("");
          }}
        >
          # {room?.title ?? t("teamWork.botRoom")}
        </Pick>
        {pick(
          first,
          t("teamWork.botFirst"),
          (id) => {
            if (id === second?.id) verify(first?.id ?? "");
            assign(id);
            if (id === trigger) choose("");
          },
          mine,
        )}
        <ArrowRightIcon aria-hidden />
        {pick(
          second,
          t("teamWork.botSecond"),
          verify,
          mine.filter((a) => a.id !== first?.id),
        )}{" "}
        {t("teamWork.botProof")}
      </div>
      <textarea
        value={instruction}
        maxLength={300}
        rows={3}
        disabled={write.isPending}
        placeholder={t("teamWork.botNote")}
        aria-label={t("teamWork.botNote")}
        onChange={(e) => {
          describe(e.target.value);
          reset();
        }}
      />
      <div className="bt-row">
        <Pick
          className="bt-chip"
          label={t("teamWork.botFlow")}
          value={String(cadence)}
          choices={triggerItems}
          disabled={write.isPending}
          onPick={(v) => {
            reset();
            time(Number(v));
          }}
        >
          <RepeatIcon aria-hidden />
          {triggerItems.find((i) => i.id === String(cadence))?.title}
        </Pick>
        {cadence === 0 &&
          pick(
            from,
            t("teamWork.botFrom"),
            choose,
            present.filter((a) => a.id !== first?.id),
          )}
        {cadence === 0 &&
          (scopedNumber ? (
            <Pick
              label={t("teamWork.botFlow")}
              className="bt-chip"
              choices={[
                { id: "task", title: t("teamWork.botTaskOnly", { n: scopedNumber }) },
                { id: "all", title: t("teamWork.botOrigin") },
              ]}
              value={wholeRoom ? "all" : "task"}
              disabled={write.isPending}
              onPick={(v) => {
                reset();
                broaden(v === "all");
              }}
            >
              {wholeRoom ? t("teamWork.botOrigin") : t("teamWork.botTaskOnly", { n: scopedNumber })}
            </Pick>
          ) : (
            <small>{t("teamWork.botOrigin")}</small>
          ))}
        {cadence !== -1 && (
          <Pick
            className="bt-chip"
            label={t("teamWork.botFlow")}
            value={String(quota)}
            choices={[1, 2, 3, 5, 10, 20, 30].map((n) => ({
              id: String(n),
              title: t("teamWork.botLimit", { n }),
            }))}
            disabled={write.isPending}
            onPick={(v) => {
              reset();
              limit(Number(v));
            }}
          >
            {t("teamWork.botLimit", { n: quota })}
          </Pick>
        )}
      </div>
      <div className="bt-row bt-between">
        <small role="status">
          {write.isError
            ? t("teamWork.botNoGrant")
            : ready
              ? t("teamWork.botPassed")
              : mine.length < 2 && roster.status === "resolved"
                ? t("teamWork.botChoose")
                : t("teamWork.botScope")}
        </small>
        <Button size="sm" disabled={!can || write.isPending} onClick={() => void submit()}>
          {t(ready ? "teamWork.botLaunch" : "teamWork.botPreview")} <ArrowRightIcon aria-hidden />
        </Button>
      </div>
    </div>
  );
}
export function RunItem({
  plan,
  run,
  team,
  project,
  jump,
  reuse,
}: {
  plan: Assignment;
  run: Run;
  team: Team;
  project: string;
  jump: Jump;
  reuse?: () => void;
}) {
  const nav = useNav();
  const self = useRef<HTMLDivElement>(null);
  const { search } = useLocation();
  useEffect(() => {
    if (new URLSearchParams(search).get("run") === run.id)
      self.current?.scrollIntoView({ block: "center" });
  }, [run.id, search]);
  const { rule, owner } = plan;
  const write = useRuleWrite(team.viewer);
  const [choice, set] = useState<Choice | null>(null);
  const [note, change] = useState("");
  const [worker, assign] = useState("");
  const candidates = team.agents.filter(
    (a) => a.created_by_user_id === team.viewer && a.id !== rule.reviewer && a.id !== run.worker,
  );
  const replacement = candidates.find((a) => a.id === worker);
  const who = (id: string) => team.agents.find((a) => a.id === id);
  const history = run.attempts;
  const latest = history.at(-1);
  const stale = history.length >= 8 || (!!history[0] && Date.now() - history[0].at >= 86400000);
  const actions = availableActions(run.phase, rule.paused, stale).filter(
    (a) => a !== "accept" || run.evidence,
  );
  function submit(action: Choice) {
    if (write.isPending || !actions.includes(action)) return;
    write.mutate(
      {
        agent: owner,
        command: {
          action: "resolve",
          id: run.id,
          revision: run.revision,
          evidence: run.evidence,
          choice: action,
          note: note.trim(),
          ...(action === "reassign" ? { worker } : {}),
        },
      },
      {
        onSuccess: () => {
          change("");
          set(null);
        },
      },
    );
  }
  return (
    <div ref={self} className="bt-run" data-phase={run.phase}>
      <div className="bt-row bt-between">
        <b className="bt-status">
          {t(
            run.phase === "working" && run.stage === "verify"
              ? "teamWork.botVerify"
              : phaseLabels[run.phase],
          )}
        </b>
        <small>{ruleTime(run.at)}</small>
        <button
          className="bt-link"
          onClick={() => nav.go(deliveryUrl(project, { run_id: run.id }))}
        >
          {translate("查看变更", "View change")} ↗
        </button>
        <button
          className="bt-link"
          onClick={() =>
            jump({ workspaceId: project, channelId: rule.conversation, messageId: run.id })
          }
        >
          {t("teamWork.botShow")} ↗
        </button>
      </div>
      <ol>
        {history.map((a) => {
          const agent = who(a.agent);
          return (
            <li key={a.task}>
              {agent && <Portrait agent={agent} avatars={team.avatars} />}
              <div>
                <div className="bt-row">
                  <b>{agent ? agentName(agent) : t("teamWork.ownerUnavailable")}</b>
                  <small>
                    {t(a.stage === "verify" ? "teamWork.botProof" : "teamWork.botWork")}
                  </small>
                  <button
                    className="bt-link"
                    onClick={() => nav.go(studioTaskUrl(project, a.task))}
                  >
                    #{a.number}
                  </button>
                </div>
                {a.report && (
                  <details open={a === latest || run.phase === "review"}>
                    <summary>
                      {t("teamWork.botArtifact")} · {ruleTime(a.at)}
                    </summary>
                    <p dir="auto">{a.report}</p>
                    {a.message && (
                      <button
                        className="bt-link"
                        onClick={() =>
                          jump({
                            workspaceId: project,
                            channelId: rule.conversation,
                            threadRootId: run.id,
                            messageId: a.message!,
                          })
                        }
                      >
                        {t("teamWork.inChat")} ↗
                      </button>
                    )}
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {write.isError && <p role="alert">{t("teamWork.botConflict")}</p>}
      {stale && actions.length > 0 && <small>{t("teamWork.botMax")}</small>}
      {choice && actions.includes(choice) ? (
        <>
          {choice === "reassign" && (
            <Pick
              label={t("teamWork.botReassign")}
              className="bt-chip"
              value={worker}
              choices={actors(team, candidates)}
              onPick={assign}
            >
              {replacement ? agentName(replacement) : t("teamWork.botFirst")}
            </Pick>
          )}
          {choice !== "stop" && (
            <textarea
              aria-label={t("teamWork.botInstructions")}
              placeholder={t("teamWork.botInstructions")}
              rows={2}
              value={note}
              maxLength={240}
              onChange={(e) => change(e.target.value)}
            />
          )}
          <div className="bt-row">
            <small>{t(choice === "stop" ? "teamWork.botHold" : "teamWork.botReasonConfirm")}</small>
            <button className="bt-link" onClick={() => set(null)}>
              {t("common.cancel")}
            </button>
            <Button
              size="xs"
              disabled={
                write.isPending ||
                (choice === "reassign" && !replacement) ||
                (choice === "return" && !note.trim())
              }
              onClick={() => submit(choice)}
            >
              {t(actionLabels[choice])}
            </Button>
          </div>
        </>
      ) : (
        <div className="bt-row">
          {actions.map((a) =>
            a === "reassign" && !candidates.length ? null : (
              <Button
                size="xs"
                variant={a === "accept" ? "default" : "outline"}
                key={a}
                disabled={write.isPending}
                onClick={() => (a === "accept" ? submit(a) : set(a))}
              >
                {t(actionLabels[a])}
              </Button>
            ),
          )}
          {reuse && run.phase === "accepted" && (
            <button className="bt-link" onClick={reuse}>
              {t("teamWork.botNext")} →
            </button>
          )}
        </div>
      )}
    </div>
  );
}
function Plan({
  plan,
  team,
  jump,
  project,
  reuse,
}: {
  plan: Assignment;
  team: Team;
  jump: Jump;
  project: string;
  reuse: (run: Run) => void;
}) {
  const write = useRuleWrite(team.viewer);
  const { owner, rule, runs } = plan;
  const selected = new URLSearchParams(useLocation().search).get("run");
  const [expanded, expand] = useState(() => !!selected && runs.some((r) => r.id === selected));
  const first = team.agents.find((a) => a.id === owner),
    second = team.agents.find((a) => a.id === rule.reviewer);
  const room = team.rooms.find((r) => r.id === rule.conversation);
  const ended =
    rule.cadence > 0
      ? !!rule.outcome && !["pending", "firing"].includes(rule.outcome)
      : rule.consumed >= rule.quota;
  return (
    <section className="bt-plan">
      <div className="bt-row bt-between">
        <h3 dir="auto">{rule.title}</h3>
        <small>
          #{room?.title} ·{" "}
          {rule.once_only
            ? t("teamWork.botOnce")
            : t(triggers.find((x) => x[0] === rule.cadence)?.[1] ?? "teamWork.after")}{" "}
          · {rule.consumed}/{rule.quota}
        </small>
        {(!ended ||
          rule.paused ||
          runs.some((run) => !["accepted", "stopped"].includes(run.phase))) && (
          <button
            className="bt-link"
            disabled={write.isPending}
            title={t("teamWork.botHold")}
            onClick={() =>
              write.mutate({
                agent: owner,
                command: { action: "pause", id: rule.id, paused: !rule.paused },
              })
            }
          >
            {t(rule.paused ? "teamWork.ruleResume" : "teamWork.rulePause")}
          </button>
        )}
      </div>
      <div className="bt-row">
        {first && (
          <>
            <Portrait agent={first} avatars={team.avatars} />
            {agentName(first)}
          </>
        )}{" "}
        <ArrowRightIcon aria-hidden />
        {second ? (
          <>
            <Portrait agent={second} avatars={team.avatars} />
            {agentName(second)}
          </>
        ) : (
          t("teamWork.ownerUnavailable")
        )}
        <small>
          {rule.paused
            ? t("teamWork.paused")
            : rule.next_at
              ? ruleTime(rule.next_at)
              : rule.outcome === "failed"
                ? t("agents.failed2")
                : null}
        </small>
      </div>
      {rule.instruction !== rule.title && <p dir="auto">{rule.instruction}</p>}
      {write.isError && <p role="alert">{t("teamWork.botConflict")}</p>}
      {(expanded ? runs : runs.slice(0, 1)).map((run) => (
        <RunItem
          key={run.id + ":" + run.revision}
          {...{ plan, team, run, jump, project }}
          reuse={() => reuse(run)}
        />
      ))}
      {runs.length > 1 && (
        <button className="bt-link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {t("teamWork.botMore")} ({runs.length - 1})
        </button>
      )}
    </section>
  );
}

export function BotDesk({
  team,
  project,
  executor,
  jump,
}: {
  team: Team;
  project: string;
  executor: string;
  jump: Jump;
}) {
  const index = useBotIndex(team.agents);
  const isOnce = new URLSearchParams(useLocation().search).get("compose") === "once";
  const [copy, edit] = useState<Assignment | true | null>(isOnce ? true : null);
  const top = useRef<HTMLDivElement>(null);
  const plans = index.plans
    .filter(
      (p) =>
        (!executor ||
          executor === p.owner ||
          executor === p.rule.reviewer ||
          p.runs.some((r) => r.worker === executor)) &&
        team.rooms.some((r) => r.id === p.rule.conversation),
    )
    .sort((a, b) => (b.runs[0]?.at ?? 0) - (a.runs[0]?.at ?? 0));
  const add = !!copy || (!index.loading && !plans.length);
  return (
    <div className="bt-desk" ref={top}>
      <div className="bt-row bt-between">
        <h1>{t("teamWork.bots")}</h1>
        {!add && (
          <Button size="sm" onClick={() => edit(true)}>
            <PlusIcon />
            {t("teamWork.botLead")}
          </Button>
        )}
      </div>
      <p className="bt-summary">{t("teamWork.botExplain")}</p>
      {index.failed && (
        <button className="bt-link" onClick={index.refresh}>
          {t("teamWork.botProblem")} · {t("common.retry")}
        </button>
      )}
      {index.loading && <p role="status">{t("common.loading")}</p>}
      {add && (
        <Edit
          key={copy && copy !== true ? copy.rule.id : "new"}
          team={team}
          executor={executor}
          copy={copy && copy !== true ? copy : undefined}
          close={plans.length ? () => edit(null) : undefined}
          done={() => {
            edit(null);
            index.refresh();
          }}
        />
      )}
      {plans.map((p) => (
        <Plan
          key={p.rule.id}
          plan={p}
          {...{ team, jump, project }}
          reuse={(run) => {
            edit({ ...p, owner: run.worker, runs: [run] });
            top.current?.scrollIntoView({ block: "start" });
          }}
        />
      ))}
    </div>
  );
}
