import type { MessageDto } from "@ateam/shared";
import { ChevronRightIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { leadPhaseLabels } from "./lead-collaboration-state";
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
