import { GroupChatIcon, PrivateGroupChatIcon } from "@/icons";
import type { ConversationVisibility } from "@silverhand/shared";
import { cn } from "@/lib/cn";

export const CHANNEL_ICON_PX = { sm: 12, md: 14, lg: 24 } as const;
export type ChannelIconDensity = keyof typeof CHANNEL_ICON_PX;

export interface ChannelIconProps {
  variant: "sticker" | "utility";
  density?: ChannelIconDensity;
  visibility?: ConversationVisibility;
  className?: string;
}

export function channelGlyph(visibility?: ConversationVisibility) {
  return visibility === "private" ? PrivateGroupChatIcon : GroupChatIcon;
}

/**
 * Identity and utility surfaces share the group chat silhouette. Only identity
 * surfaces opt in to the theme's sticker chrome.
 */
export function ChannelIcon({
  variant,
  density = "md",
  visibility,
  className,
}: ChannelIconProps): JSX.Element {
  if (variant !== "sticker" && variant !== "utility") {
    throw new Error(
      `ChannelIcon: \`variant\` is required and must be 'sticker' | 'utility' (got ${String(variant)}).`,
    );
  }
  const px = CHANNEL_ICON_PX[density];

  const Glyph = channelGlyph(visibility);

  if (variant === "sticker") {
    return (
      <Glyph
        data-channel-icon
        data-sticker
        data-sticker-tone="channel"
        data-sticker-size="sm"
        data-sticker-flat
        size={px}
        className={cn("shrink-0", className)}
      />
    );
  }
  return <Glyph size={px} className={cn("shrink-0", className)} />;
}
