import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import dayjs from "dayjs";
import type { TurnContext, TurnTokenUsage } from "@ateam/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { getCurrentUserId } from "@/features/session/current-user";
import { ChevronLeftIcon, ChevronRightIcon, LayersIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { readTurnContext, turnContextKey, type ContextTurn } from "../model/turn-context";
import { TokenMeter, WingedGem } from "./token-meter";
import { TurnMaterialList, type MaterialTab } from "./turn-materials";
import "./turn-context-panel.css";

type Props = {
  turns: ContextTurn[];
  loadEarlier?: () => Promise<void>;
  loadingEarlier?: boolean;
  selected: "latest" | number | null;
  onSelect: (selection: "latest" | number | null) => void;
};

export function TurnContextPanel(props: Props) {
  return (
    <Dialog
      open={props.selected !== null}
      onOpenChange={(open) => props.onSelect(open ? "latest" : null)}
    >
      <DialogTrigger asChild>
        <button type="button" className="turn-context-trigger">
          <LayersIcon className="size-3.5" />
          {t("agents.turnContext")}
          <ChevronRightIcon className="size-3" />
        </button>
      </DialogTrigger>
      {props.selected !== null && <TurnInspector {...props} />}
    </Dialog>
  );
}

function TurnInspector({ turns, loadEarlier, loadingEarlier, selected, onSelect }: Props) {
  // Follow the newest turn until the user explicitly selects an older one.
  // Backfills and newly completed turns must not move that selection.
  const index = Math.max(
    0,
    turns.findIndex((turn) => turn.id === selected),
  );
  const choice = turns[index]!;
  const choose = (i: number) => onSelect(i === 0 ? "latest" : turns[i]!.id);
  const query = useTurnContext(choice);
  const [tab, setTab] = useState<MaterialTab>("context");
  return (
    <DialogContent className="turn-context-dialog max-w-[42rem] gap-0 p-0">
      <header className="turn-context-head">
        <DialogTitle className="flex items-center gap-2">
          <WingedGem />
          {t("agents.turnContext")}
        </DialogTitle>
        <DialogDescription className="mt-1.5 text-xs text-text-secondary">
          {t("agents.contextDescription")}
        </DialogDescription>
        <div className="turn-context-nav">
          <button
            type="button"
            aria-label={t("agents.contextOlder")}
            title={t("agents.contextOlder")}
            disabled={index === turns.length - 1}
            onClick={() => choose(index + 1)}
          >
            <ChevronLeftIcon className="size-4" />
          </button>
          <select
            aria-label={t("agents.contextSelect")}
            value={index}
            onChange={(e) => choose(Number(e.currentTarget.value))}
          >
            {turns.map((turn, i) => (
              <option key={turn.id} value={i}>
                {i === 0 ? t("agents.contextLatest") + " · " : ""}
                {dayjs(turn.at).format("MM-DD HH:mm:ss")}
                {turn.pending ? " · " + t("agents.contextPending") : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label={t("agents.contextNewer")}
            title={t("agents.contextNewer")}
            disabled={index === 0}
            onClick={() => choose(index - 1)}
          >
            <ChevronRightIcon className="size-4" />
          </button>
          {loadEarlier && (
            <button
              type="button"
              className="turn-context-earlier"
              disabled={loadingEarlier}
              onClick={() => void loadEarlier()}
            >
              {loadingEarlier ? t("agents.loading") : t("agents.loadEarlier")}
            </button>
          )}
        </div>
      </header>
      <div
        className="turn-context-scroll"
        key={choice.pending ? "pending" : choice.id}
        aria-busy={query.isFetching}
      >
        {query.isError ? (
          <p className="turn-context-status" role="alert">
            {t("agents.contextError")}
            <button type="button" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </button>
          </p>
        ) : query.data ? (
          <TurnContextBody data={query.data} usage={choice.usage} tab={tab} change={setTab} />
        ) : (
          <p className="turn-context-status" role="status">
            {t("agents.loading")}
          </p>
        )}
      </div>
    </DialogContent>
  );
}

export function useTurnContext(choice: ContextTurn) {
  return useQuery({
    queryKey: [
      ...turnContextKey,
      getCurrentUserId(),
      choice.agentId,
      choice.conversationId,
      choice.id,
    ],
    queryFn: ({ signal }) => readTurnContext(choice, signal),
    gcTime: 0,
    retry: false,
  });
}
const sessionLabels = {
  continued: "agents.contextContinued",
  observed: "agents.contextObserved",
  unknown: "agents.contextUnknown",
} as const;

export function TurnContextBody({
  data,
  usage,
  tab,
  change,
}: {
  data: TurnContext;
  usage?: TurnTokenUsage;
  tab: MaterialTab;
  change: (tab: MaterialTab) => void;
}) {
  return (
    <>
      <TurnOverview data={data} usage={usage} />
      <TurnMaterialList data={data} tab={tab} change={change} />
      {usage && <p className="turn-context-footnote">{t("agents.contextTokensNote")}</p>}
    </>
  );
}

export function TurnOverview({ data, usage }: { data: TurnContext; usage?: TurnTokenUsage }) {
  return (
    <>
      <TokenMeter
        title={t("agents.contextTokens")}
        input={usage?.input_tokens ?? 0}
        output={usage?.output_tokens ?? 0}
        usage={usage}
        missing={
          !usage
            ? t(data.complete ? "agents.contextNoTokens" : "agents.contextAwaitTokens")
            : undefined
        }
      />
      <div className="turn-context-scope">
        <strong>
          {t(data.scope === "agent" ? "agents.acrossConversations" : "agents.perConversation")}
        </strong>
        <span>{t(sessionLabels[data.session])}</span>
        <time>
          {dayjs(data.first_at).format("HH:mm:ss")} – {dayjs(data.last_at).format("HH:mm:ss")}
        </time>
      </div>
      {data.partial && <p className="turn-context-notice">{t("agents.contextPartial")}</p>}
    </>
  );
}
