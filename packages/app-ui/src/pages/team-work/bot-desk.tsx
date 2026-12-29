import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import type { AgentDto } from "@ateam/shared";
import { t } from "@/lib/i18n";

import { Button } from "@/components/ui/button";
import { ArrowRightIcon } from "@/icons";
import { useNav } from "@/router";
import { deliveryUrl, copy as translate } from "@/features/workspaces/delivery-model";
import { studioTaskUrl } from "@/navigation/project-studio";

import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { Pick, Portrait } from "./flow-parts";
import {
  agentName,
  ruleTime,
  useRuleWrite,
  type Team,
} from "@/features/agents/automation/automation-service";
import { triggers } from "@/features/agents/automation/automation-model";
import {
  actionLabels,
  availableActions,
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
export function Plan({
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
