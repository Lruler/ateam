import { useMemo, useState, type ReactNode } from "react";
import dayjs from "dayjs";
import type { TurnContext } from "@ateam/shared";
import { MessageLink } from "@/features/messages/components/message-link";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  FileIcon,
  InfoIcon,
  LayersIcon,
  LinkIcon,
  MessageIcon,
  OpenExternalIcon,
  TaskIcon,
  ToolIcon,
  ViewIcon,
} from "@/icons";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import {
  turnResults,
  turnSources,
  type ExcerptPart,
  type TurnInput,
  type Outcome,
} from "../model/turn-materials";
import "./turn-materials.css";

type Sources = ReturnType<typeof turnSources>;
type Results = ReturnType<typeof turnResults>;
export type MaterialTab = "context" | "links" | "tools";

const inputs = {
  message: { label: "agents.turnMessages", icon: MessageIcon },
  assignment: { label: "agents.contextAssignment", icon: TaskIcon },
  observe: { label: "agents.contextObserve", icon: ViewIcon },
  system: { label: "agents.contextSystem", icon: InfoIcon },
} as const;
const outcomes = {
  success: "agents.callSuccess",
  failed: "agents.callFailed",
  cancelled: "agents.callCancelled",
  completed: "agents.callCompleted",
  unknown: "agents.callUnknown",
  countOnly: "agents.turnNoDetails",
} as const;

export function TurnMaterialList({
  data,
  tab,
  change,
}: {
  data: TurnContext;
  tab: MaterialTab;
  change: (tab: MaterialTab) => void;
}) {
  const sources = useMemo(() => turnSources(data.inputs), [data.inputs]);
  const results = useMemo(() => turnResults(data), [data]);
  const categories = [
    {
      id: "context",
      label: t("agents.turnSources"),
      icon: MessageIcon,
      count: sources.messages.length,
      total: data.received,
      title: t("agents.contextReceipts", { count: data.received }),
      content: <Messages sources={sources} />,
    },
    {
      id: "links",
      label: t("agents.turnLinks"),
      icon: LinkIcon,
      count: sources.links.length,
      total: sources.links.length,
      title: t("agents.turnLinkNote"),
      content: <ExternalLinks links={sources.links} />,
    },
    {
      id: "tools",
      label: t("agents.turnResults"),
      icon: ToolIcon,
      count: results.recorded,
      total: results.total,
      title: t("agents.turnResultRatio", { recorded: results.recorded, total: results.total }),
      content: <ToolResults results={results} compactions={data.compactions} />,
    },
  ] as const;
  return (
    <>
      <div role="group" className="turn-material-tabs" aria-label={t("agents.turnSummary")}>
        {categories.map(({ id, label, icon: Icon, count, total, title }) => (
          <button
            key={id}
            type="button"
            title={title}
            aria-pressed={tab === id}
            onClick={() => change(id)}
          >
            <span>
              <Icon />
              {count}
              {total !== count && <small>/{total}</small>}
            </span>
            {label}
          </button>
        ))}
      </div>
      <div key={tab} className="turn-materials">
        {categories.find((c) => c.id === tab)?.content}
      </div>
    </>
  );
}

function Group({
  icon,
  label,
  count,
  children,
  limit = 4,
  open = false,
  times = false,
  available = count,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  children: (visible: number) => ReactNode;
  limit?: number;
  open?: boolean;
  times?: boolean;
  available?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!count) return null;
  return (
    <details className="turn-group" open={open}>
      <summary>
        {icon}
        <b title={label}>{label}</b>
        <span>
          {times && "×"}
          {count}
        </span>
        <ChevronRightIcon className="size-3.5" />
      </summary>
      {children(expanded ? count : limit)}
      {available > limit && (
        <button
          type="button"
          className="turn-load"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "agents.showLess" : "agents.showAll")}
        </button>
      )}
    </details>
  );
}

function Messages({ sources: { messages, files, handoffs } }: { sources: Sources }) {
  if (!messages.length) return <p>{t("agents.contextEmpty")}</p>;
  const kinds = Object.keys(inputs) as TurnInput["kind"][];
  const first = kinds.find((kind) => messages.some(({ input }) => input.kind === kind));
  return (
    <>
      {kinds.map((kind) => {
        const rows = messages.filter(({ input }) => input.kind === kind);
        const { label, icon: Icon } = inputs[kind];
        return (
          <Group
            key={kind}
            label={t(label)}
            icon={<Icon />}
            count={rows.length}
            open={first === kind}
          >
            {(limit) => (
              <ol className="turn-context-inputs">
                {rows.slice(0, limit).map(({ input, parts }) => (
                  <InputRecord key={input.message_id} input={input} parts={parts} />
                ))}
              </ol>
            )}
          </Group>
        );
      })}
      <Group label={t("agents.turnHandoffs")} icon={<LayersIcon />} count={handoffs.length} open>
        {(limit) =>
          handoffs.slice(0, limit).map(({ input, handoff, parts }, i) => (
            <blockquote key={i}>
              <strong>{t("agents.contextHandoff", { number: handoff.number })}</strong>
              {input.task_number !== null && <small> → #{input.task_number}</small>}
              <Excerpt parts={parts} />
            </blockquote>
          ))
        }
      </Group>
      <Group label={t("agents.turnFiles")} icon={<FileIcon />} count={files.length}>
        {(limit) =>
          files.slice(0, limit).map(({ input, name }, i) => (
            <div key={i} className="turn-file">
              <FileIcon />
              <div>
                <strong>{name}</strong>
                <Origin input={input} />
              </div>
            </div>
          ))
        }
      </Group>
    </>
  );
}

function roomName(input: TurnInput) {
  return input.direct ? t("agents.directMessages") : input.channel || t("agents.contextGroup");
}

function Origin({ input, children }: { input: TurnInput; children?: ReactNode }) {
  const label = t(input.kind === "message" ? "agents.contextMessage" : inputs[input.kind].label);
  return (
    <div className="turn-context-origin">
      <strong>{input.sender || label}</strong>
      <span>{roomName(input)}</span>
      {input.sender && input.kind !== "message" && <span>{label}</span>}
      {input.task_number !== null && <b>#{input.task_number}</b>}
      {input.historical && (
        <span className="turn-context-matched">{t("agents.contextHistorical")}</span>
      )}
      {children}
    </div>
  );
}

function Excerpt({ parts }: { parts: ExcerptPart[] }) {
  if (!parts.length) return null;
  return (
    <p>
      {parts.map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          <MessageLink key={i} href={part.href}>
            {part.label || part.host}
            <OpenExternalIcon />
          </MessageLink>
        ),
      )}
    </p>
  );
}

function InputRecord({ input, parts }: Sources["messages"][number]) {
  const [copied, setCopied] = useState(false);
  const copyLabel = t(copied ? "agents.contextCopied" : "agents.contextCopy");
  async function copy() {
    try {
      await navigator.clipboard.writeText(input.excerpt + (input.truncated ? "…" : ""));
      setCopied(true);
    } catch {
      toast.error(t("common.copyFailed"));
    }
  }
  return (
    <li>
      <Origin input={input}>
        {input.excerpt && (
          <button
            type="button"
            title={copyLabel}
            aria-label={copyLabel}
            onClick={copy}
            onBlur={() => setCopied(false)}
          >
            {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </button>
        )}
      </Origin>
      <Excerpt parts={parts} />
    </li>
  );
}

function ExternalLinks({ links }: Pick<Sources, "links">) {
  if (!links.length) return <p>{t("agents.turnNoLinks")}</p>;
  return (
    <>
      <ul className="turn-links">
        {links.map(({ href, host, label, origins }) => (
          <li key={href}>
            <MessageLink href={href}>
              <span>{label || host}</span>
              <OpenExternalIcon />
              <small>{href}</small>
            </MessageLink>
            {origins.map(({ input, handoff }, i) =>
              handoff ? (
                <div className="turn-context-origin" key={i}>
                  <strong>{t("agents.contextHandoff", { number: handoff.number })}</strong>
                  <span>{roomName(input)}</span>
                </div>
              ) : (
                <Origin input={input} key={i} />
              ),
            )}
          </li>
        ))}
      </ul>
      <p>{t("agents.turnLinkNote")}</p>
    </>
  );
}

function ToolResults({ results, compactions }: { results: Results; compactions: number }) {
  const { groups, total, recorded, counts } = results;
  const [filter, setFilter] = useState<Outcome | "all">("all");
  const active = filter !== "all" && counts[filter] ? filter : "all";
  const filters: (Outcome | "all")[] = ["all", ...(Object.keys(counts) as Outcome[])];
  return (
    <>
      {compactions > 0 && <p>{t("agents.contextCompactions", { count: compactions })}</p>}
      {total > 0 && (
        <>
          <div className="turn-result-summary">
            <span>
              {t("agents.contextTools")} <b>{total}</b>
            </span>
            <span>
              {t("agents.turnRecorded")} <b>{recorded}</b>
            </span>
          </div>
          <div className="turn-outcomes" role="group" aria-label={t("agents.turnResultSummary")}>
            {filters.map((status) => {
              const count = status === "all" ? total : counts[status];
              if (!count) return null;
              return (
                <button
                  key={status}
                  type="button"
                  aria-pressed={active === status}
                  data-outcome={status}
                  onClick={() => setFilter(status === active ? "all" : status)}
                >
                  {t(status === "all" ? "agents.all" : outcomes[status])} <b>{count}</b>
                </button>
              );
            })}
          </div>
          {groups.map(({ name, calls, countOnly }, i) => {
            const rows =
              active === "all"
                ? calls
                : calls.filter((call) => (call.outcome ?? "unknown") === active);
            const missing = active === "countOnly" || active === "all" ? countOnly : 0;
            const count = rows.length + missing;
            if (!count) return null;
            return (
              <Group
                label={name}
                count={count}
                available={rows.length}
                icon={<ToolIcon />}
                key={active + ":" + name}
                open={active !== "all" || i === 0}
                limit={5}
                times
              >
                {(limit) => (
                  <>
                    {rows.slice(0, limit).map((call, j) => (
                      <div key={j} className="turn-call" data-outcome={call.outcome}>
                        <time>{dayjs(call.at).format("HH:mm:ss")}</time>
                        <span>
                          {t(call.outcome ? outcomes[call.outcome] : "agents.callUnknown")}
                        </span>
                        {call.elapsed_ms != null && (
                          <small>
                            {t("agents.elapsedSeconds", { seconds: call.elapsed_ms / 1000 })}
                          </small>
                        )}
                      </div>
                    ))}
                    {missing > 0 && (
                      <p>
                        {t("agents.onlyCallCount")} ×{missing}
                      </p>
                    )}
                  </>
                )}
              </Group>
            );
          })}
        </>
      )}
      <p>{t(total ? "agents.callPrivacy" : "agents.contextNoTools")}</p>
    </>
  );
}
