import { forwardRef, type ComponentProps, type HTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { ChannelIcon } from "@/components/channel-icon";
import { RunSpinner } from "@/components/run-spinner";
import type { RowBadge } from "@/features/attention/attention-mode";
import {
  ConversationRowLayout,
  MutedMarker,
  SidebarUnreadDot,
} from "@/components/layout/sidebar-shared";

interface ChannelRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onSelect"> {
  selected: boolean;
  column: "outer" | "nested";
  draggable?: boolean;
  onSelect: () => void;
  channelTitle: string;
  visibility?: ComponentProps<typeof ChannelIcon>["visibility"];
  muted: boolean;
  badge: RowBadge | null;
  /** An agent is working in this channel right now. */
  running?: boolean;
}

export const ChannelRow = forwardRef<HTMLDivElement, ChannelRowProps>(function ChannelRow(
  { channelTitle, visibility, muted, badge, running, ...layout },
  ref,
): JSX.Element {
  const visibilityLabel = visibility
    ? t(
        visibility === "private"
          ? "conversationShell.privateChannel"
          : "conversationShell.publicChannel",
      )
    : undefined;
  return (
    <ConversationRowLayout ref={ref} {...layout} description={visibilityLabel}>
      <div title={visibilityLabel} className="flex size-5.5 shrink-0 items-center justify-center">
        <ChannelIcon variant="sticker" visibility={visibility} />
      </div>
      <span className={cn("min-w-0 truncate", layout.selected && "font-medium")}>
        {channelTitle}
      </span>
      {running ? (
        <RunSpinner
          label={t("conversationShell.agentsRunning")}
          className="ml-auto size-3 text-text-muted"
        />
      ) : null}
      {muted ? (
        <span className="flex shrink-0 items-center">
          <MutedMarker />
        </span>
      ) : null}
      {badge ? (
        <SidebarUnreadDot count={badge.count} tier={badge.tier} className="ml-auto" />
      ) : null}
    </ConversationRowLayout>
  );
});
