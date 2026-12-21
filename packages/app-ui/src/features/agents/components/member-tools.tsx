import type { AgentDto } from "@ateam/shared";
import { useState } from "react";
import { t } from "@/lib/i18n";
import { routes, useNav } from "@/router";
import { useAbilityCatalog } from "@/features/messages/hooks/use-ability-catalog";
import { abilityKey } from "@/features/messages/model/composer-abilities";
import { sourceLabel } from "@/features/messages/components/composer-abilities";
import { useAgentStreamActivity } from "../hooks/use-agent-stream-activity";
import { useAgents } from "../hooks/hooks";
import { useBotIndex } from "@/features/agents/automation/use-bot-index";
import { phaseLabels } from "@/features/agents/automation/bot-model";

function Usage({ agent }: { agent: AgentDto }) {
  const stream = useAgentStreamActivity(agent.id);
  const tools = useAbilityCatalog(agent, undefined, ["skill", "mcp"]);
  const calls = new Set<string>();
  for (const e of [...stream.events].reverse()) {
    const name = (e.payload as Record<string, unknown> | null)?.name;
    if (e.kind === "tool_call" && typeof name === "string" && name.length <= 160) calls.add(name);
    if (calls.size >= 12) break;
  }
  return (
    <div className="mt-3 grid gap-3 text-xs">
      <div>
        <strong>{t("teamWork.botUsage")}</strong>
        <p className="mt-1 text-text-muted [overflow-wrap:anywhere]">
          {stream.phase === "error"
            ? t("teamWork.readFailure")
            : stream.phase === "loading"
              ? t("common.loading")
              : [...calls].join(" · ") || t("teamWork.botUnknown")}
        </p>
      </div>
      <div className="flex items-center justify-between">
        <strong>
          {t("teamWork.botData")} · {tools.items.length}
        </strong>
        <button
          type="button"
          className="focus-outline text-accent"
          disabled={tools.fetching}
          onClick={tools.refresh}
        >
          {t("agents.browserRefresh")}
        </button>
      </div>
      {(tools.loading || tools.error || tools.incomplete) && (
        <span role="status">{tools.loading ? t("common.loading") : t("teamWork.readFailure")}</span>
      )}
      <ul className="max-h-52 overflow-auto">
        {tools.items.map((item) => (
          <li key={abilityKey(item)} className="flex justify-between gap-3 py-1">
            <span className="[overflow-wrap:anywhere]">
              {item.kind === "skill" ? "Skill" : "MCP"} · {item.name}
            </span>
            <span className="shrink-0 text-text-muted">{sourceLabel(item, agent)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MemberTools({ agent }: { agent: AgentDto }) {
  const [open, set] = useState(false);
  const members = useAgents({ scope: "owned" });
  const index = useBotIndex(members.data ?? [agent]);
  const failed = index.failed;
  const plans = index.plans.filter(
    (p) =>
      p.owner === agent.id ||
      p.rule.reviewer === agent.id ||
      p.runs.some((r) => r.worker === agent.id),
  );
  const nav = useNav();
  return (
    <section className="agent-profile-projects">
      <details onToggle={(e) => set(e.currentTarget.open)}>
        <summary className="focus-outline cursor-pointer text-sm font-semibold">
          {t("teamWork.botRuntime")} · Skill / MCP
        </summary>
        {open && <Usage agent={agent} />}
      </details>
      {failed && <p className="text-xs text-text-muted">{t("teamWork.botProblem")}</p>}
      {plans.length > 0 && <h3 className="mt-3 text-sm font-semibold">{t("teamWork.bots")}</h3>}
      {plans.map(({ rule, runs }) => (
        <button
          key={rule.id}
          type="button"
          className="focus-outline flex w-full justify-between gap-3 py-2 text-left text-xs"
          onClick={() =>
            nav.go(
              routes.work() +
                "?" +
                new URLSearchParams({
                  project: rule.workspace ?? "",
                  view: "rules",
                  executor: agent.id,
                }),
            )
          }
        >
          <span className="truncate">{rule.title}</span>
          <span className="shrink-0 text-text-muted">
            {rule.paused
              ? t("teamWork.paused")
              : runs[0]
                ? t(phaseLabels[runs[0].phase])
                : t("teamWork.waiting")}{" "}
            ↗
          </span>
        </button>
      ))}
    </section>
  );
}
