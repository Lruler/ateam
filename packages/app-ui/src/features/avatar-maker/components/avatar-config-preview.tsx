import { portraitImage } from "@/lib/agent-portraits";
import { t } from "@/lib/i18n";
import type { PortraitAvatarConfig } from "../model/avatar-portraits";

/** A portrait as a square of `size`, or filling its parent when no size is given. */
export function AvatarConfigPreview({
  config,
  size,
}: {
  config: PortraitAvatarConfig;
  size?: number;
}) {
  return (
    <img
      className="block size-full shrink-0 object-cover"
      style={size ? { width: size, height: size } : undefined}
      src={portraitImage(config.character)}
      alt={t("avatarMaker.avatarPreview")}
      draggable={false}
    />
  );
}
