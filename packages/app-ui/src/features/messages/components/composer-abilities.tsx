import * as Popover from "@radix-ui/react-popover";
import { useState, useRef, useEffect, type RefObject } from "react";
import { TEMPORARY_CHAT_LIMITS, runtimeCatalogEntry, type AgentDto } from "@ateam/shared";
import { AgentAvatar } from "@/components/agent-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { useAbilityCatalog } from "../hooks/use-ability-catalog";
import {
  CheckIcon,
  CloseIcon,
  IntegrationIcon,
  LayersIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import {
  abilityKey,
  containsSelection,
  filterAbilities,
  recentAbilities,
  toggleAbility,
  type AbilityDraft,
  type Ability,
} from "../model/composer-abilities";
import "./composer-abilities.css";

type Controls = {
  agents: readonly AgentDto[];
  selected?: AbilityDraft;
  invalid?: boolean;
  disabled: boolean;
  change: (draft: AbilityDraft | undefined) => void;
  resume: () => void;
};
const label = (a: AgentDto) => a.display_name.trim() || a.name;
const symbol = (kind: Ability["kind"]) =>
  kind === "skill" ? <LayersIcon aria-hidden /> : <IntegrationIcon aria-hidden />;

export function sourceLabel(item: Ability, agent: Pick<AgentDto, "runtime">) {
  switch (item.source) {
    case "profile":
      return "Ateam";
    case "runtime":
      return runtimeCatalogEntry(agent.runtime).label;
    case "shared":
      return t("messages.abilityShared");
    case "project":
      return t("messages.abilityProject");
    case "plugin":
      return t("messages.abilityPlugin");
  }
}
function displayName(item: Ability) {
  if (item.source !== "plugin" || item.kind !== "mcp") return item.name;
  const [, plugin, server] = item.name.split(":");
  return plugin === server ? server : item.name.replace(/^plugin:/, "");
}

export function useAbilityStatus(
  agents: readonly AgentDto[],
  selected?: AbilityDraft,
  workspaceId?: string,
) {
  const agent = agents.find((a) => a.id === selected?.agentId);
  const catalog = useAbilityCatalog(agent, workspaceId, selected?.items.map((i) => i.kind) ?? []);
  if (!selected) return "ready";
  if (!agent || catalog.error) return "invalid";
  if (catalog.loading || catalog.fetching) return "loading";
  return containsSelection(catalog.items, selected, agent.runtime, agent.host_id)
    ? "ready"
    : "invalid";
}

export function AbilityChips({ agents, selected, disabled, change, resume, invalid }: Controls) {
  if (!selected) return null;
  const current = agents.find((a) => a.id === selected.agentId);
  return (
    <div className="ability-chips" data-selected-abilities>
      {current ? (
        <strong dir="auto">{label(current)}</strong>
      ) : (
        <span role="alert">{t("messages.abilityUnavailable")}</span>
      )}
      {invalid && current && <span role="alert">{t("messages.abilityStale")}</span>}
      {selected.items.map((item) => (
        <button
          key={abilityKey(item)}
          type="button"
          className="focus-outline"
          data-kind={item.kind}
          disabled={disabled}
          aria-label={t("messages.abilityRemove", {
            name: item.name + " · " + sourceLabel(item, selected),
          })}
          title={item.name + " · " + sourceLabel(item, selected)}
          onClick={() => {
            change(
              toggleAbility(
                selected,
                { id: selected.agentId, runtime: selected.runtime, host_id: selected.hostId },
                item,
              ),
            );
            resume();
          }}
        >
          {symbol(item.kind)}
          <span>{displayName(item)}</span>
          <small>{sourceLabel(item, selected)}</small>
          <CloseIcon aria-hidden />
        </button>
      ))}
    </div>
  );
}

type PickerProps = Controls & {
  temporary?: boolean;
  triggerRef: RefObject<HTMLButtonElement>;
  workspaceId?: string;
  preferred?: string;
  avatars: ReadonlyMap<string, string | null>;
};
export function AbilityPicker({
  temporary = false,
  triggerRef,
  workspaceId,
  preferred,
  avatars,
  agents,
  selected,
  change,
  disabled,
  resume,
}: PickerProps) {
  const [opened, setOpen] = useState(false);
  const [target, pickTarget] = useState<string>();
  const [kind, setKind] = useState<Ability["kind"] | "all">("all");
  const [query, search] = useState("");
  const restore = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const agent = selected
    ? agents.find((a) => a.id === selected.agentId)
    : (agents.find((a) => a.id === (target ?? preferred)) ?? agents[0]);
  const open = opened && !disabled && !!agent;
  const active = useAbilityCatalog(
    open ? agent : undefined,
    workspaceId,
    kind === "all" ? ["skill", "mcp"] : [kind],
  );
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (disabled || !agent) setOpen(false);
  }, [disabled, agent]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [agent?.id, kind, query]);
  if (!agent) return null;
  const history = temporary ? [] : recentAbilities(agent);
  const names = temporary ? active.items.filter((item) => item.source !== "project") : active.items;
  const tabs = ["all", "skill", "mcp"] as const;
  const labelForPicker = t(temporary ? "chat.tempSkills" : "messages.abilityTrigger");
  const matches = open
    ? filterAbilities(names, kind, query, history, (item) => sourceLabel(item, agent))
    : [];
  const error = active.error
    ? t("messages.abilityError")
    : active.loading
      ? t("common.loading")
      : null;
  const focus = () => field.current?.focus();
  const choose = (item: Ability) => change(toggleAbility(selected, agent, item));
  const meta = temporary
    ? t("chat.tempSkillHint")
    : active.legacy
      ? t("messages.abilityLegacy")
      : active.incomplete
        ? t("messages.abilityPartial")
        : kind === "mcp" || selected?.items.some((i) => i.kind === "mcp")
          ? t("messages.abilityConfigured")
          : t("messages.abilityScope");
  function finish() {
    restore.current = true;
    setOpen(false);
  }
  return (
    <Popover.Root
      open={open}
      modal={false}
      onOpenChange={(next) => {
        if (next) {
          pickTarget(preferred);
          search("");
          setKind("all");
          restore.current = false;
        }
        setOpen(next);
      }}
    >
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className="ability-trigger focus-outline"
          data-composer-tool="abilities"
          disabled={disabled}
          title={labelForPicker + " · ⌘/"}
          aria-label={labelForPicker}
          aria-keyshortcuts="Meta+/ Control+/"
        >
          <LayersIcon className="ability-glyph" aria-hidden />
          <span>{t(temporary ? "chat.tempSkills" : "messages.abilities")}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={12}
          collisionPadding={12}
          className="ability-menu"
          aria-label={labelForPicker}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            focus();
          }}
          onEscapeKeyDown={() => {
            restore.current = true;
          }}
          onCloseAutoFocus={(e) => {
            if (restore.current) {
              e.preventDefault();
              resume();
            }
          }}
        >
          <div className="ability-actors" role="group" aria-label={t("messages.abilityAgent")}>
            {agents.map((a) => (
              <button
                type="button"
                key={a.id}
                className="focus-outline"
                aria-pressed={a.id === agent.id}
                disabled={!!selected && a.id !== selected.agentId}
                title={
                  selected && a.id !== selected.agentId ? t("messages.abilitySwitch") : label(a)
                }
                onClick={() => {
                  pickTarget(a.id);
                  search("");
                  focus();
                }}
              >
                <AgentAvatar
                  runtime={a.runtime}
                  avatarObjectUrl={avatars.get(a.id)}
                  size={AVATAR_PX.sm}
                  alt=""
                />
                <span dir="auto">{label(a)}</span>
              </button>
            ))}
          </div>
          <div className="ability-tabs">
            {tabs.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={k === kind}
                className="focus-outline"
                onClick={() => {
                  setKind(k);
                  focus();
                }}
              >
                {k !== "all" && symbol(k)}
                {k === "all" ? t("messages.abilityAll") : k === "skill" ? "Skill" : "MCP"}
                {!error && (
                  <span>
                    {k === "all" ? names.length : names.filter((i) => i.kind === k).length}
                  </span>
                )}
              </button>
            ))}
            <button
              type="button"
              className="focus-outline"
              aria-label={t("messages.abilityRefresh")}
              title={t("messages.abilityRefresh")}
              disabled={active.fetching}
              onClick={active.refresh}
            >
              <RefreshIcon
                className={active.fetching ? "motion-safe:animate-spin" : ""}
                aria-hidden
              />
            </button>
          </div>
          <label className="ability-search">
            <SearchIcon aria-hidden />
            <input
              ref={field}
              type="search"
              value={query}
              placeholder={t(temporary ? "chat.tempFindSkill" : "messages.abilitySearch")}
              aria-label={t(temporary ? "chat.tempFindSkill" : "messages.abilitySearch")}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (!error && matches.length === 1) {
                    choose(matches[0]!);
                    finish();
                  }
                }
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  e.currentTarget
                    .closest(".ability-menu")
                    ?.querySelector<HTMLButtonElement>(".ability-items button")
                    ?.focus();
                }
              }}
            />
          </label>
          <div
            ref={list}
            className="ability-items"
            onKeyDown={(e) => {
              if (!(e.target instanceof HTMLButtonElement)) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const next =
                  e.key === "ArrowDown"
                    ? e.target.nextElementSibling
                    : e.target.previousElementSibling;
                if (next instanceof HTMLButtonElement) next.focus();
                else focus();
              }
            }}
          >
            {error ? (
              <div role="status">{error}</div>
            ) : !matches.length ? (
              <div role="status">
                {query.trim()
                  ? t("messages.abilityEmpty")
                  : t(
                      kind === "all"
                        ? "messages.abilityNone"
                        : kind === "skill"
                          ? "messages.abilityNoSkills"
                          : "messages.abilityNoMcp",
                    )}
              </div>
            ) : (
              matches.map((item) => {
                const key = abilityKey(item);
                const checked = selected?.items.some((i) => abilityKey(i) === key) ?? false;
                const source = sourceLabel(item, agent);
                const recent = !query.trim() && history.includes(key);
                return (
                  <button
                    type="button"
                    className="focus-outline"
                    key={key}
                    aria-pressed={checked}
                    data-kind={item.kind}
                    data-source={item.source}
                    disabled={
                      temporary &&
                      !checked &&
                      (selected?.items.length ?? 0) >= TEMPORARY_CHAT_LIMITS.skills
                    }
                    title={item.name + " · " + source}
                    onClick={() => choose(item)}
                  >
                    <i>{symbol(item.kind)}</i>
                    <span>{displayName(item)}</span>
                    {recent && <em>{t("messages.abilityRecent")}</em>}
                    <small>{source}</small>
                    {checked ? <CheckIcon aria-hidden /> : <PlusIcon aria-hidden />}
                  </button>
                );
              })
            )}
          </div>
          <footer>
            <span role="status">{meta}</span>
            <button type="button" className="focus-outline" onClick={finish}>
              {t("messages.abilityDone")}
              {selected ? ` · ${selected.items.length}` : ""}
            </button>
          </footer>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
