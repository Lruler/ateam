import type { AvatarDesign, RuntimeKind } from "@silverhand/shared";
import {
  defaultPortraitAvatar,
  normalizePortraitAvatar,
  PORTRAIT_AVATAR_VERSION,
  type PortraitAvatarConfig,
} from "./avatar-portraits";

// Sent as the multipart `AVATAR_DESIGN_FIELD`, set before `file`: older backends
// stop reading at `file`, and every upload bridge keeps string fields first.
export function avatarDesignField(config: PortraitAvatarConfig): string {
  if (!config.character) throw new Error("No character selected");
  const wire: AvatarDesign = {
    parts_version: PORTRAIT_AVATAR_VERSION,
    config: { kind: config.kind, character: config.character },
  };

  return JSON.stringify(wire);
}

export function editorStartConfig(
  design: AvatarDesign | null | undefined,
  runtime?: RuntimeKind,
): PortraitAvatarConfig {
  if (design?.config.kind !== "portrait") return defaultPortraitAvatar(runtime);
  const { config, parts_version: version } = design;
  if (version === 2 && config.character === "codex") {
    return normalizePortraitAvatar({ ...config, character: "gpt" }, runtime);
  }
  return normalizePortraitAvatar(config, runtime);
}
