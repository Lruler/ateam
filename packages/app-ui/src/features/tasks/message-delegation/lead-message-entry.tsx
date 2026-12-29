import type { MessageDto } from "@ateam/shared";
import { ChevronRightIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { copy } from "@/features/workspaces/delivery-model";
import { leadAssignmentStatus } from "./lead-collaboration-graph";
import { leadFocus, leadPhaseLabels } from "./lead-collaboration-state";
import { MagicMark } from "./magic-moment";
import { useLeadCollaboration } from "./use-lead-collaboration";

export function LeadMessageEntry({
  source,
  label,
  open,
}: {
  source: MessageDto;
  label: string;
  open: () => void;
}) {
  const { data } = useLeadCollaboration(source.conversation_id, source.id, false);
  const snapshot = source.metadata?.lead_dispatch;
  const storedPhase =
    snapshot && typeof snapshot === "object" && "status" in snapshot ? snapshot.status : undefined;
  const phase = data?.lead?.status ?? storedPhase;
  const count = data?.assignments.filter((row) => row.status === "in_review").length ?? 0;
  const status =
    count > 0
      ? t("conversationShell.taskReview") + " · " + count
      : typeof phase === "string" && Object.hasOwn(leadPhaseLabels, phase)
        ? t(leadPhaseLabels[phase as keyof typeof leadPhaseLabels])
        : undefined;
  const action = t("conversationShell.leadRequestOpen");

  return (
    <button
      type="button"
      className="cw-lead-request-button focus-outline"
      onClick={open}
      aria-label={action}
      aria-description={status ? label + " · " + status : label}
      title={action}
    >
      <MagicMark />
      <span className="truncate">{label}</span>
      {status && <span className="cw-lead-message-stage">{status}</span>}
      <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
    </button>
  );
}

export function CollaborationHint({
  source,
  open,
}: {
  source: Pick<MessageDto, "conversation_id" | "id">;
  open: () => void;
}) {
  const { data, isError } = useLeadCollaboration(source.conversation_id, source.id, true, 15000);
  if (!data || isError) return null;
  const focus = leadFocus(data.assignments);
  const phase = data.lead?.status;
  if (!focus && (!phase || phase === "dispatched")) return null;
  const next =
    focus &&
    data.assignments.find((r) =>
      r.inputs?.some((input) => input.task_id === focus.task_id && input.released_at == null),
    );
  const label = focus
    ? leadAssignmentStatus(focus) +
      " · " +
      (focus.owner_name || focus.title) +
      (next ? copy(" · 影响 ", " · Blocks ") + next.title : "")
    : t(leadPhaseLabels[phase!]);
  return (
    <button
      type="button"
      className="focus-outline max-w-[min(23vw,240px)] truncate rounded-full bg-accent-soft px-2 py-1 text-xs text-accent"
      title={label}
      onClick={open}
    >
      ✧ {label}
    </button>
  );
}
