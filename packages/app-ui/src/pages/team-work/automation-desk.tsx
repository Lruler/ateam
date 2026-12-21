import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AgentDto } from "@ateam/shared";
import { useCancelAgentSchedule } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { getCurrentUserId } from "@/features/session/current-user";
import { playMagicMoment } from "@/features/tasks/message-delegation/magic-moment";
import { useChannelsForWorkspace } from "@/features/workspaces/hooks";
import { joinedProjectChats } from "@/features/workspaces/project-studio-model";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  GroupChatIcon,
  MembersIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  TaskIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { routes, useNav } from "@/router";
import {
  contextForTask,
  ruleState,
  starters,
  triggers,
  type Starter,
  type Rule,
  outcomes,
} from "@/features/agents/automation/automation-model";
import { toast } from "@/lib/toast";
import {
  callRule,
  agentName,
  ruleTime,
  useRuleWrite,
  type Team,
} from "@/features/agents/automation/automation-service";
import { Pick, Portrait } from "./flow-parts";
import { AutomationEditor } from "./automation-editor";
import { BotDesk } from "./bot-desk";
import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import "./automation.css";

type Context = {
  jump: (target: MessageJumpTarget) => boolean;
  project: string;
  params: URLSearchParams;
  agents: AgentDto[];
};
const recipes = ["retest", "digest", "check"] as const;
const captions = {
  retest: "teamWork.useRetest",
  digest: "teamWork.useDigest",
  check: "teamWork.useCheck",
} as const;
const filters = {
  all: "teamWork.allRules",
  active: "teamWork.activeRules",
  paused: "teamWork.paused",
  ended: "teamWork.archivedRules",
} as const;
type Status = keyof typeof filters;
function Recipes({ start, close }: { start: (recipe: Starter) => void; close?: () => void }) {
  return (
    <section className="af-recipes" aria-label={t("teamWork.launchpad")}>
      <div className="af-section-head">
        <h2>{t("teamWork.launchpad")}</h2>
        {close && (
          <button type="button" className="af-link focus-outline" onClick={close}>
            {t("common.cancel")}
          </button>
        )}
      </div>
      <div>
        {recipes.map((key) => {
          const Icon = key === "retest" ? RepeatIcon : key === "digest" ? TaskIcon : ClockIcon;
          return (
            <button
              key={key}
              className="af-recipe focus-outline"
              data-recipe={key}
              onClick={() => start(key)}
              type="button"
            >
              <span aria-hidden className="af-glyph">
                <Icon />
                <i>✦</i>
              </span>
              <strong>
                {t(starters[key].title)}
                <ArrowRightIcon aria-hidden />
              </strong>
              <span>{t(captions[key])}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
function AutomationRow({ rule, owner, team }: { rule: Rule; owner: AgentDto; team: Team }) {
  const write = useRuleWrite(team.viewer);
  const cancel = useCancelAgentSchedule(owner.id);
  const busy = write.isPending || cancel.isPending;
  const state = ruleState(rule);
  const source = team.agents.find((a) => a.id === rule.source);
  const room = team.rooms.find((r) => r.id === rule.conversation);
  const frequency = triggers.find(([v]) => v === rule.cadence);
  const action = rule.paused
    ? "teamWork.ruleResume"
    : rule.cadence
      ? "teamWork.ruleStop"
      : "teamWork.rulePause";
  const status = rule.outcome && outcomes[rule.outcome];
  const row = useRef<HTMLElement>(null);
  const running = rule.outcome === "firing";
  const live = state === "active";
  const failed = !!rule.problem || rule.outcome === "failed";
  const showAction =
    state !== "ended" && (!rule.cadence || (!!rule.schedule_id && rule.outcome === "pending"));
  function toggle() {
    if (busy) return;
    if (!rule.cadence)
      write.mutate(
        { agent: owner.id, command: { action: "pause", id: rule.id, paused: !rule.paused } },
        {
          onSuccess: () => {
            if (row.current && rule.paused) playMagicMoment(row.current, "meteor");
          },
        },
      );
    else if (rule.schedule_id) cancel.mutate(rule.schedule_id);
  }
  return (
    <article className="af-rule" data-state={state} ref={row}>
      <div className="af-avatars" aria-hidden>
        {source ? (
          <Portrait agent={source} tier="lg" avatars={team.avatars} />
        ) : (
          <span>
            <ClockIcon />
          </span>
        )}
        <Portrait agent={owner} tier="lg" avatars={team.avatars} />
      </div>
      <div className="af-rule-main">
        <strong dir="auto">
          {rule.title}
          {rule.task_number && <small>#{rule.task_number}</small>}
        </strong>
        <div className="af-route-copy">
          <b dir="auto">{source ? agentName(source) : frequency && t(frequency[1])}</b>
          <ArrowRightIcon aria-hidden />
          <b dir="auto">{agentName(owner)}</b>
          <ArrowRightIcon aria-hidden />
          <GroupChatIcon aria-hidden />
          <b dir="auto">{room?.title}</b>
        </div>
      </div>
      <div className="af-timing">
        <span data-problem={failed}>
          <i />
          {t(
            rule.paused
              ? "teamWork.paused"
              : failed
                ? "agents.failed2"
                : running
                  ? "agents.scheduleFiring"
                  : live
                    ? rule.next_at
                      ? "teamWork.ruleRunning"
                      : "teamWork.waiting"
                    : (status ?? "teamWork.archivedRules"),
          )}
        </span>
        <small>
          {rule.next_at
            ? t("teamWork.atNext", { time: ruleTime(rule.next_at) })
            : t("teamWork.consumed", { count: rule.consumed, n: rule.quota })}
        </small>
      </div>
      <div className="af-toggle-slot">
        {showAction && (
          <button
            className="af-toggle focus-outline"
            type="button"
            disabled={busy}
            onClick={toggle}
            title={t(action)}
            aria-label={t(action) + " · " + rule.title}
          >
            {rule.paused ? (
              <PlayIcon aria-hidden />
            ) : rule.cadence ? (
              <span className="af-stop" aria-hidden />
            ) : (
              <span className="af-pause" aria-hidden />
            )}
            {t(action)}
          </button>
        )}
      </div>
      {(write.isError || cancel.isError) && (
        <p role="alert">{t(write.isError ? "teamWork.ruleRetry" : "agents.cancelFailed")}</p>
      )}
      {rule.problem && (
        <p role="status">
          {t("agents.wakeFailures", { count: Math.max(rule.failures, 1) })} · {rule.problem}
        </p>
      )}
      <details className="af-more">
        <summary aria-label={rule.title + " · " + t("teamWork.lastResult")}>
          <ChevronDownIcon aria-hidden />
        </summary>
        <div>
          <span>{t("teamWork.consumed", { count: rule.consumed, n: rule.quota })}</span>
          {status && (
            <span>
              {t("teamWork.lastResult")} · {t(status)}
            </span>
          )}
          {rule.last_at && <time>{t("teamWork.lastAt", { time: ruleTime(rule.last_at) })}</time>}
        </div>
      </details>
    </article>
  );
}

function Library({
  project,
  team,
  owner,
  setOwner,
  created,
  start,
}: {
  project: string;
  team: Team;
  owner: string;
  setOwner: (id: string) => void;
  created: boolean;
  start: (recipe: Starter) => void;
}) {
  const [filter, setFilter] = useState<Status>("all");
  const [adding, show] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const mine = team.agents.filter((a) => a.created_by_user_id === team.viewer);
  const requested = mine.filter((a) => !owner || owner === a.id);
  const ids = requested.map((a) => a.id).sort();
  // Limit simultaneous per-owner reads for projects with many agents. Cache
  // only rules belonging to a currently joined room in the active project.
  const rooms = team.rooms.map((r) => r.id).sort();
  const query = useQuery({
    queryKey: ["workspaces", project, "automations", team.viewer, ids, rooms],
    enabled: ids.length > 0,
    retry: false,
    refetchInterval: 45000,
    queryFn: async ({ signal }) => {
      const items: { ownerId: string; rule: Rule }[] = [];
      let failures = 0;
      for (let i = 0; i < ids.length; i += 4) {
        signal.throwIfAborted();
        const batch = ids.slice(i, i + 4);
        const results = await Promise.allSettled(
          batch.map((id) => callRule(id, { action: "list" }, signal)),
        );
        results.forEach((res, j) => {
          if (res.status === "rejected") {
            failures++;
            return;
          }
          for (const rule of res.value.rules)
            if (!rule.reviewer && rooms.includes(rule.conversation))
              items.push({ ownerId: batch[j]!, rule });
        });
      }
      return { items, failures };
    },
  });
  const index = new Map(mine.map((a) => [a.id, a]));
  const rules = (query.isError ? [] : (query.data?.items ?? [])).filter(
    (item) => index.has(item.ownerId) && rooms.includes(item.rule.conversation),
  );
  const priority = { active: 0, paused: 1, ended: 2 };
  const visible = rules
    .filter(({ rule }) => filter === "all" || filter === ruleState(rule))
    .sort(
      (a, b) =>
        priority[ruleState(a.rule)] - priority[ruleState(b.rule)] ||
        (b.rule.last_at ?? 0) - (a.rule.last_at ?? 0),
    );
  const populated = !!rules.length || !!owner;
  useEffect(() => {
    if (created && page.current) playMagicMoment(page.current, "finish");
  }, [created]);
  return (
    <div className="af-library" ref={page}>
      <header className="af-heading">
        <h1>{t("teamWork.rules")}</h1>
        {created && (
          <span role="status" className="af-success">
            <CheckIcon aria-hidden />
            {t("teamWork.ruleReady")}
          </span>
        )}
        {populated && !adding && (
          <button type="button" className="af-primary focus-outline" onClick={() => show(true)}>
            <PlusIcon aria-hidden />
            {t("teamWork.startNew")}
          </button>
        )}
      </header>
      {(!populated || adding) && !query.isPending && (
        <Recipes start={start} close={populated ? () => show(false) : undefined} />
      )}
      {populated && (
        <div className="af-library-tools">
          <div role="group" aria-label={t("teamWork.rulesTitle")}>
            {(Object.keys(filters) as Status[]).map((key) => (
              <button
                type="button"
                key={key}
                className="focus-outline"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {t(filters[key])}
                {key === "all" && <b>{rules.length}</b>}
              </button>
            ))}
          </div>
          <Pick
            className="af-owner-filter"
            value={owner}
            label={t("teamWork.executor")}
            choices={[
              { id: "", title: t("teamWork.allOwners"), icon: <MembersIcon aria-hidden /> },
              ...mine.map((a) => ({
                id: a.id,
                title: agentName(a),
                icon: <Portrait agent={a} avatars={team.avatars} />,
              })),
            ]}
            onPick={(id) => {
              setOwner(id);
              setFilter("all");
            }}
          >
            <MembersIcon aria-hidden />
            <span>
              {owner && index.has(owner) ? agentName(index.get(owner)!) : t("teamWork.allOwners")}
            </span>
          </Pick>
        </div>
      )}
      {query.isError || query.data?.failures ? (
        <p role="alert">
          {t("teamWork.ruleError")}{" "}
          <button
            className="af-link focus-outline"
            type="button"
            onClick={() => void query.refetch()}
          >
            {t("common.retry")}
          </button>
        </p>
      ) : null}
      {query.isPending && ids.length ? (
        <p className="af-note" role="status">
          {t("common.loading")}
        </p>
      ) : visible.length ? (
        <section aria-label={t("teamWork.rulesTitle")}>
          {visible.map(({ rule, ownerId }) => (
            <AutomationRow team={team} rule={rule} owner={index.get(ownerId)!} key={rule.id} />
          ))}
        </section>
      ) : (
        populated &&
        !query.data?.failures &&
        !query.isError && <p className="af-note">{t("teamWork.rulesEmpty")}</p>
      )}
    </div>
  );
}

export function AutomationDesk({ project, params, agents, jump }: Context) {
  const viewer = getCurrentUserId();
  const nav = useNav();
  const avatars = useAgentAvatarObjectUrls(agents);
  const chats = useChannelsForWorkspace(project, true);
  const example = contextForTask(params);
  const owner = params.get("executor") ?? "";
  const [bots, selectBots] = useState(!example && params.get("mode") !== "reminders");
  function openLibrary(id: string) {
    const next = new URLSearchParams({ project, view: "rules", mode: "reminders" });
    if (id) next.set("executor", id);
    nav.go(routes.work() + "?" + next, { replace: true });
  }
  const [starter, setStarter] = useState<Starter | null>(example ? "retest" : null);
  const [created, mark] = useState(false);
  const fromTask = params.get("fromTask");
  const rooms = joinedProjectChats(project, chats.data ?? []).filter((r) => r.closed_at === null);
  const owned = agents.some((a) => a.created_by_user_id === viewer);
  if (chats.isError)
    return (
      <p role="alert">
        {t("teamWork.readFailure")}{" "}
        <button
          className="af-link focus-outline"
          type="button"
          onClick={() => void chats.refetch()}
        >
          {t("common.retry")}
        </button>
      </p>
    );
  if (chats.isPending) return <p role="status">{t("common.loading")}</p>;
  if (!rooms.length || !owned || !viewer)
    return (
      <div className="af-empty">
        <h1>{t("teamWork.rules")}</h1>
        <p>{t(!rooms.length ? "teamWork.noRoom" : "teamWork.noOwner")}</p>
        <button
          className="af-link focus-outline"
          type="button"
          onClick={() => nav.go(routes.project(project))}
        >
          {t("teamWork.projectOpen")} →
        </button>
      </div>
    );
  if (owner && !agents.some((a) => a.id === owner && a.created_by_user_id === viewer))
    return (
      <div className="af-empty">
        <p role="alert">{t("teamWork.ownerUnavailable")}</p>
        <button type="button" className="af-link focus-outline" onClick={() => openLibrary("")}>
          {t("teamWork.allOwners")}
        </button>
      </div>
    );
  const team = { agents, rooms, avatars, viewer };
  const back = () => {
    setStarter(null);
    if (example) openLibrary(owner);
  };
  const context = example;
  return (
    <div className="af-desk">
      {!starter && (
        <div className="bt-switch" role="group" aria-label={t("teamWork.rules")}>
          <button aria-pressed={bots} onClick={() => selectBots(true)}>
            {t("teamWork.bots")}
          </button>
          <button aria-pressed={!bots} onClick={() => selectBots(false)}>
            {t("teamWork.botOther")}
          </button>
        </div>
      )}
      {bots && !starter ? (
        <BotDesk team={team} executor={owner} project={project} jump={jump} />
      ) : starter ? (
        context === "invalid" ? (
          <p role="alert">
            {t("teamWork.restrictedScope")}{" "}
            <button type="button" className="af-link focus-outline" onClick={back}>
              {t("teamWork.goRules")}
            </button>
          </p>
        ) : (
          <AutomationEditor
            {...team}
            starter={starter}
            example={context}
            executor={owner || null}
            origin={
              fromTask
                ? () =>
                    nav.go(
                      routes.work() +
                        "?" +
                        new URLSearchParams({ project, view: "inbox", taskReview: fromTask }),
                    )
                : undefined
            }
            back={back}
            done={(agent) => {
              setStarter(null);
              if (example || (owner && owner !== agent)) {
                toast.success(t("teamWork.ruleReady"));
                openLibrary(owner ? agent : "");
              } else mark(true);
            }}
          />
        )
      ) : (
        <Library
          project={project}
          team={team}
          owner={owner}
          setOwner={openLibrary}
          created={created}
          start={(recipe) => {
            mark(false);
            setStarter(recipe);
          }}
        />
      )}
    </div>
  );
}
