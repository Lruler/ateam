import type { RuntimeKind } from "@ateam/shared";
import {
  AVATAR_PORTRAIT_IDS,
  defaultPortraitId,
  type AvatarPortraitId,
} from "@/lib/agent-portraits";

export const PORTRAIT_AVATAR_VERSION = 3;

export interface PortraitAvatarConfig {
  kind: "portrait";
  character: AvatarPortraitId | null;
}

export function defaultPortraitAvatar(runtime?: RuntimeKind): PortraitAvatarConfig {
  return {
    kind: "portrait",
    character: defaultPortraitId(runtime),
  };
}

export function shufflePortraitAvatar(config: PortraitAvatarConfig): PortraitAvatarConfig {
  const choices = AVATAR_PORTRAIT_IDS.filter((id) => id !== config.character);
  const character = choices[Math.floor(Math.random() * choices.length)] ?? config.character;
  return { kind: "portrait", character };
}

export function normalizePortraitAvatar(
  config: Record<string, unknown>,
  runtime?: RuntimeKind,
): PortraitAvatarConfig {
  return {
    kind: "portrait",
    character:
      AVATAR_PORTRAIT_IDS.find((id) => id === config.character) ?? defaultPortraitId(runtime),
  };
}
