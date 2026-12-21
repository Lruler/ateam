import { useEffect, useRef, useState, type ReactNode } from "react";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { Button } from "@/components/ui/button";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  EditIcon,
  GroupChatIcon,
  HashIcon,
  PlayIcon,
  RepeatIcon,
  UserIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { MagicMark } from "@/features/tasks/message-delegation/magic-moment";
import {
  chooseActors,
  buildCommand,
  starters,
  triggers,
  type Starter,
  type Draft,
  type Result,
  type RuleContext,
} from "@/features/agents/automation/automation-model";
import {
  agentName,
  ruleTime,
  useRuleWrite,
  type Team,
} from "@/features/agents/automation/automation-service";
import { Pick, Portrait, type Choice, Thread } from "./flow-parts";

type Props = Team & {
  starter: Starter;
  example: RuleContext | null;
  executor: string | null;
  back: () => void;
  origin?: () => void;
  done: (agent: string) => void;
};
function Node({
  label,
  title,
  icon,
  choices,
  value,
  locked,
  disabled,
  onPick,
}: {
  label: string;
  title: string;
  icon: ReactNode;
  choices: Choice[];
  value: string;
  locked?: boolean;
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <div className="af-node">
      <span>{label}</span>
      <Pick
        className="af-role"
        label={label}
        value={value}
        choices={choices}
        locked={locked}
        disabled={disabled}
        onPick={onPick}
      >
        <span className="af-emblem">{icon}</span>
        <strong dir="auto" title={title}>
          {title}
        </strong>
      </Pick>
    </div>
  );
}

export function AutomationEditor(props: Props) {
  const { example, rooms, agents, viewer, executor, starter, avatars, back, done } = props;
  const [roomId, setRoom] = useState(example?.channel ?? rooms[0]?.id ?? "");
  const room = rooms.find((r) => r.id === roomId);
  const roster = useConversationMembers(room?.id ?? null);
  const loaded = roster.status === "resolved" && !roster.readError;
  const ids = new Set(roster.members.flatMap((m) => (m.kind === "agent" ? [m.agent_id] : [])));
  const participants = agents.filter((a) => ids.has(a.id));
  const mine = participants.filter((a) => a.created_by_user_id === viewer);
  const preset = starters[starter];
  const event = starter === "retest";
  const [draft, setDraft] = useState<Draft>(() => ({
    key: crypto.randomUUID(),
    conversation: roomId,
    cadence: preset.cadence,
    task_number: example?.number ?? null,
    source: example?.source ?? null,
    instruction: t(preset.brief),
    title: t(preset.title),
    quota: 5,
  }));
  const [picked, setPicked] = useState<string | null>(executor);
  const initialized = useRef<string | null>(null);
  const [preview, setPreview] = useState<Result | null>(null);
  const [editing, edit] = useState<"title" | "brief" | "limit" | null>(null);
  const [before, setBefore] = useState(draft);
  const write = useRuleWrite(viewer);
  const busy = write.isPending;
  const footer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loaded || initialized.current === roomId) return;
    initialized.current = roomId;
    const actors = chooseActors(participants, viewer, example?.source ?? null, executor);
    setPicked(actors.executor);
    setDraft((d) => ({ ...d, source: event ? actors.source : null }));
  }, [loaded, roomId, participants, viewer, example, executor, event]);
  useEffect(() => {
    if (preview || write.isError) footer.current?.scrollIntoView({ block: "nearest" });
  }, [preview, write.isError]);
  const owner = mine.find((a) => a.id === picked);
  const source = participants.find((a) => a.id === draft.source);
  const agentChoices = (person: Team["agents"][number]) => ({
    id: person.id,
    title: agentName(person),
    icon: <Portrait agent={person} avatars={avatars} />,
  });
  const targetChoices = mine.filter((a) => !event || a.id !== source?.id).map(agentChoices);
  const fromChoices = participants.filter((a) => a.id !== owner?.id).map(agentChoices);
  const roomsMenu = rooms.map((r) => ({
    id: r.id,
    title: r.title,
    icon: <HashIcon aria-hidden />,
  }));
  const times = triggers
    .filter(([n]) => n > 0)
    .map(([n, label]) => ({ id: String(n), title: t(label), icon: <ClockIcon aria-hidden /> }));
  const limit = event ? 300 : 500;
  const tooLong = draft.instruction.length > limit;
  const selectedTime = times.find((choice) => choice.id === String(draft.cadence))?.title ?? "";
  const valid =
    !!room &&
    loaded &&
    !!owner &&
    (!event || (!!source && owner.id !== source.id)) &&
    !!draft.title.trim() &&
    !!draft.instruction.trim() &&
    !tooLong &&
    Number.isInteger(draft.quota) &&
    draft.quota >= 1 &&
    draft.quota <= 30;
  function update(patch: Partial<Draft>) {
    setPreview(null);
    setDraft((d) => ({ ...d, ...patch, key: crypto.randomUUID() }));
    write.reset();
  }
  function start(field: typeof editing) {
    setBefore(draft);
    edit(field);
  }
  function submit() {
    if (!valid || !owner || busy) return;
    const agent = owner.id;
    write.mutate(
      { agent, command: buildCommand(draft, !preview) },
      {
        onSuccess: (result) => {
          if (!preview) setPreview(result);
          else done(agent);
        },
      },
    );
  }
  const animated = preview && valid;
  const actorIcon = (a: typeof owner) =>
    a ? <Portrait agent={a} avatars={avatars} tier="3xl" /> : <UserIcon aria-hidden />;
  const label = (a: typeof owner) => (a ? agentName(a) : t("teamWork.pickAgent"));
  const settingsDisabled = busy || !!editing;
  return (
    <div className="af-compose" data-checked={!!animated}>
      <div className="af-heading">
        <button
          className="af-back focus-outline"
          type="button"
          aria-label={t("teamWork.goRules")}
          disabled={busy}
          onClick={back}
        >
          <ArrowLeftIcon aria-hidden />
        </button>
        {editing === "title" ? (
          <input
            className="af-title-input focus-outline"
            aria-label={t("teamWork.ruleName")}
            value={draft.title}
            autoFocus
            maxLength={72}
            onChange={(e) => update({ title: e.target.value })}
            onBlur={() => {
              if (!draft.title.trim()) update({ title: before.title });
              edit(null);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                update({ title: before.title });
                edit(null);
              }
            }}
          />
        ) : (
          <h1>
            <button
              type="button"
              className="focus-outline"
              title={t("teamWork.editTitle")}
              disabled={settingsDisabled}
              onClick={() => start("title")}
            >
              {draft.title}
              <EditIcon aria-hidden />
            </button>
          </h1>
        )}
        {example &&
          (props.origin ? (
            <button
              type="button"
              className="af-origin focus-outline"
              disabled={busy}
              onClick={props.origin}
            >
              {t("teamWork.readyFromTask", { n: example.number })}
              <ArrowRightIcon aria-hidden />
            </button>
          ) : (
            <span className="af-origin">{t("teamWork.readyFromTask", { n: example.number })}</span>
          ))}
      </div>
      <section aria-label={t("teamWork.routeLabel")} className="af-map">
        <Thread />
        {event && !example && source && owner && source.created_by_user_id === viewer ? (
          <button
            type="button"
            className="af-sigil af-first focus-outline"
            disabled={settingsDisabled}
            title={t("teamWork.swapRoles")}
            aria-label={t("teamWork.swapRoles")}
            onClick={() => {
              setPicked(source.id);
              update({ source: owner.id });
            }}
          >
            <RepeatIcon aria-hidden />
          </button>
        ) : (
          <i aria-hidden className="af-sigil af-first">
            ✦
          </i>
        )}
        <i aria-hidden className="af-sigil af-second">
          ✦
        </i>
        <Node
          label={t(event ? "teamWork.onDelivery" : "teamWork.byWhen")}
          title={event ? label(source) : selectedTime}
          icon={event ? actorIcon(source) : <ClockIcon aria-hidden />}
          value={event ? (draft.source ?? "") : String(draft.cadence)}
          choices={event ? fromChoices : times}
          locked={!!example}
          disabled={settingsDisabled}
          onPick={(id) => update(event ? { source: id } : { cadence: Number(id) })}
        />
        <Node
          label={t("teamWork.executor")}
          title={label(owner)}
          icon={actorIcon(owner)}
          value={owner?.id ?? ""}
          choices={targetChoices}
          disabled={settingsDisabled}
          onPick={(id) => {
            setPicked(id);
            update({});
          }}
        />
        <Node
          label={t("teamWork.deliveryTo")}
          title={room?.title ?? t("teamWork.selectRoom")}
          icon={<GroupChatIcon aria-hidden />}
          value={roomId}
          choices={roomsMenu}
          locked={!!example}
          disabled={settingsDisabled}
          onPick={(id) => {
            if (id === roomId) return;
            setRoom(id);
            update({ conversation: id });
          }}
        />
      </section>
      {!room || roster.status === "not_found" || roster.status === "unauthorized" ? (
        <p role="alert">{t("teamWork.restrictedScope")}</p>
      ) : roster.readError ? (
        <button className="af-link focus-outline" type="button" onClick={roster.retry}>
          {t("common.retry")}
        </button>
      ) : !loaded ? (
        <p role="status">{t("common.loading")}</p>
      ) : !owner || (event && !source) ? (
        <p role="alert">
          {t(
            !owner
              ? targetChoices.length
                ? "teamWork.pickExecutor"
                : "teamWork.noExecutor"
              : "teamWork.noSource",
          )}
        </p>
      ) : null}
      <div className="af-brief">
        <div className="af-brief-title">
          <MagicMark />
          {t("teamWork.ruleTask")}
        </div>
        {editing === "brief" ? (
          <div className="af-writing">
            <textarea
              aria-label={t("teamWork.ruleTask")}
              rows={4}
              autoFocus
              value={draft.instruction}
              onChange={(e) => update({ instruction: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  update({ instruction: before.instruction });
                  edit(null);
                } else if (
                  e.key === "Enter" &&
                  (e.metaKey || e.ctrlKey) &&
                  !tooLong &&
                  draft.instruction.trim()
                )
                  edit(null);
              }}
            />
            <div>
              <span>
                {draft.instruction.length} / {limit}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  update({ instruction: before.instruction });
                  edit(null);
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                disabled={tooLong || !draft.instruction.trim()}
                onClick={() => edit(null)}
              >
                {t("teamWork.saveBrief")}
              </Button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={settingsDisabled}
            aria-label={t("teamWork.editBrief")}
            className="af-text focus-outline"
            onClick={() => start("brief")}
          >
            <span dir="auto">{draft.instruction}</span>
            <EditIcon aria-hidden />
          </button>
        )}
        {tooLong && <p role="alert">{t("teamWork.longText", { limit })}</p>}
      </div>
      <div className="af-controls">
        {example && (
          <Pick
            label={t("teamWork.triggerScope")}
            value={draft.task_number ? "one" : "all"}
            className="af-token"
            choices={[
              { id: "one", title: t("teamWork.onlyTask", { number: example.number }) },
              { id: "all", title: t("teamWork.allFuture") },
            ]}
            disabled={settingsDisabled}
            onPick={(id) => update({ task_number: id === "one" ? example.number : null })}
          >
            <HashIcon aria-hidden />
            {draft.task_number ? t("teamWork.onTask", { n: example.number }) : t("teamWork.future")}
          </Pick>
        )}
        <Pick
          className="af-token"
          label={t("teamWork.maxTimes")}
          disabled={settingsDisabled}
          value={String(draft.quota)}
          onPick={(id) => update({ quota: Number(id) })}
          choices={Array.from({ length: 30 }, (_, i) => ({
            id: String(i + 1),
            title: t("teamWork.times", { n: i + 1 }),
          }))}
        >
          <RepeatIcon aria-hidden />
          {t("teamWork.ruleBound", { n: draft.quota })}
        </Pick>
        {event && <small>{t("teamWork.quotaHelp")}</small>}
      </div>
      <div className="af-confirm" ref={footer}>
        {write.isError ? (
          <span role="alert">{t("teamWork.ruleRetry")}</span>
        ) : animated ? (
          <div role="status">
            <CheckIcon aria-hidden />
            <div>
              <strong>{t("teamWork.previewed")}</strong>
              <span>
                {preview?.next
                  ? t("teamWork.nextAt", { time: ruleTime(preview.next) })
                  : draft.task_number
                    ? t("teamWork.onlyTask", { number: draft.task_number })
                    : t("teamWork.allFuture")}
              </span>
            </div>
          </div>
        ) : (
          <span>{event && draft.task_number === null ? t("teamWork.allFuture") : null}</span>
        )}
        <Button
          type="button"
          size="sm"
          className="af-launch"
          disabled={settingsDisabled || !valid}
          onClick={submit}
        >
          {preview ? <CheckIcon aria-hidden /> : <PlayIcon aria-hidden />}
          {t(busy ? "common.loading" : preview ? "teamWork.ruleStart" : "teamWork.ruleCheck")}
        </Button>
      </div>
    </div>
  );
}
