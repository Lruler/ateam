import { MembersIcon } from "@/icons";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import { t } from "@/lib/i18n";

export function MemberStrip({
  channelId,
  onOpenMembers,
}: {
  channelId: string;
  onOpenMembers: () => void;
}): JSX.Element {
  const roster = useConversationMembers(channelId);
  const count = roster.status === "resolved" ? roster.members.length : null;
  const label = t("conversationShell.memberDirectoryTitle");
  return (
    <button
      type="button"
      data-member-strip
      onClick={onOpenMembers}
      data-member-count={count ?? undefined}
      aria-label={label}
      aria-description={
        count === null ? undefined : t("conversationShell.memberDirectoryCount", { count })
      }
      title={label}
      className="focus-outline flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-(--control-radius) px-1.5 text-text-secondary hover:bg-bg-hover hover:text-text-primary"
    >
      <MembersIcon aria-hidden className="size-4 shrink-0" />
      {count !== null ? (
        <span aria-hidden className="text-xs tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}
