import type { TemporaryAction } from "@ateam/shared";
import * as Popover from "@radix-ui/react-popover";
import { useState } from "react";
import { ComposerLeadToggle } from "@/features/messages/components/composer-lead-controls";
import { CheckIcon, ChevronUpIcon, GroupChatIcon } from "@/icons";
import { t } from "@/lib/i18n";
import type { Target, Trace } from "./task-turn";

export function LeadControls({
  name,
  choices,
  peers,
  disabled,
  change,
}: {
  name: string;
  choices: Target[];
  peers?: Target[];
  disabled: boolean;
  change: (peers?: Target[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const names = peers?.map((peer) => peer.name).join(" · ");
  const toggle = () => {
    change(peers ? undefined : []);
    setOpen(!peers);
  };
  return (
    <>
      <ComposerLeadToggle active={!!peers} disabled={disabled} toggle={toggle} />
      {peers && (
        <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
          <Popover.Trigger
            className="home-peers"
            disabled={disabled}
            aria-label={names ? t("chat.tempPeers") + " · " + names : t("chat.tempPeers")}
            title={names || undefined}
          >
            <GroupChatIcon aria-hidden className="size-4" />
            <span>
              {peers.length > 1
                ? t("chat.tempPeerCount", { count: String(peers.length) })
                : names || t("chat.tempPeers")}
            </span>
            <ChevronUpIcon aria-hidden className="size-3.5" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="home-info home-members"
              side="top"
              align="end"
              collisionPadding={12}
              sideOffset={12}
              aria-label={t("chat.tempPeers")}
            >
              <strong>{t("chat.tempPeers")}</strong>
              <p>{t("chat.tempPeersHint", { name })}</p>
              {choices.length === 0 && <p>{t("chat.tempNoPeers")}</p>}
              {choices.map((peer) => {
                const checked = peers.some((p) => p.agentId === peer.agentId);
                return (
                  <button
                    key={peer.agentId}
                    type="button"
                    className="home-choice"
                    aria-pressed={checked}
                    onClick={() =>
                      change(
                        checked
                          ? peers.filter((p) => p.agentId !== peer.agentId)
                          : [...peers, peer],
                      )
                    }
                  >
                    <span>
                      <b>{peer.name}</b>
                      <small>{peer.model}</small>
                    </span>
                    {checked && <CheckIcon className="size-4" />}
                  </button>
                );
              })}
              <button type="button" className="home-member-done" onClick={() => setOpen(false)}>
                {t("messages.abilityDone")}
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  );
}

const actionLabel = {
  approval: "chat.tempToolReview",
  running: "chat.tempToolRunning",
  done: "chat.tempToolDone",
  failed: "chat.tempToolFailed",
  denied: "chat.tempToolDenied",
} as const;

function ToolAction({
  action,
  decide,
}: {
  action: TemporaryAction;
  decide?: (id: string, allow: boolean) => void;
}) {
  const review = action.state === "approval";
  const title = (action.kind === "script" ? t("chat.tempScript") : "MCP") + " · " + action.name;
  const status = t(actionLabel[action.state]);
  if (!review)
    return (
      <details className="home-action" data-state={action.state}>
        <summary>
          {title}
          <strong>{status}</strong>
        </summary>
        {action.detail && <pre>{action.detail}</pre>}
      </details>
    );
  return (
    <div role="group" className="home-action" data-state="approval" aria-label={status}>
      <b>{title}</b>
      <pre>{action.detail}</pre>
      <p>{t("chat.tempToolInfo")}</p>
      <div>
        <button type="button" onClick={() => decide?.(action.id, false)}>
          {t("chat.tempToolDecline")}
        </button>
        <button type="button" className="home-allow" onClick={() => decide?.(action.id, true)}>
          {t("chat.tempToolApprove")}
        </button>
      </div>
    </div>
  );
}

export function HomeQuestion({
  trace,
  name,
  pending = false,
  decide,
}: {
  trace: Trace;
  name: string;
  pending?: boolean;
  decide?: (id: string, allow: boolean) => void;
}) {
  const { steps } = trace;
  const done = steps?.filter((s) => !!s.result).length ?? 0;
  return (
    <>
      <div className="home-question">
        <p>{trace.prompt}</p>
        {(trace.files.length > 0 || trace.skills.length > 0) && (
          <small>{[...trace.files, ...trace.skills].join(" · ")}</small>
        )}
      </div>
      {steps && steps.length > 0 && (
        <details className="home-trace" open={pending}>
          <summary>
            <GroupChatIcon className="size-4" aria-hidden />
            {t("chat.tempTrace", { name, done: String(done), total: String(steps.length) })}
          </summary>
          {steps.map((step, i) => (
            <div key={i}>
              <b>{step.name}</b>
              <p>{step.assignment}</p>
              <small>
                {step.result ?? (step.failed ? t("chat.tempStepError") : t("chat.tempPending"))}
              </small>
            </div>
          ))}
        </details>
      )}
      {trace.actions?.map((action) => (
        <ToolAction key={action.id} action={action} decide={decide} />
      ))}
    </>
  );
}

export function pendingLabel({ steps, actions }: Trace) {
  const last = actions?.at(-1);
  if (last)
    return last.state === "approval" || last.state === "running"
      ? t(actionLabel[last.state])
      : t("chat.tempToolPending");
  if (!steps) return t("chat.tempPending");
  if (!steps.length) return t("chat.tempPlanning");
  if (steps.some((step) => !step.result && !step.failed)) return t("chat.tempWorking");
  return t("chat.tempSummarizing");
}
