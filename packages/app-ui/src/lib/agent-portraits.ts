import type { RuntimeKind } from "@silverhand/shared";
import neutralPortrait from "../assets/agent-portraits/default.svg";
import catalog from "./agent-portrait-catalog.json";

export const AVATAR_PORTRAIT_NAMES = catalog.names;

export type AvatarPortraitId = keyof typeof AVATAR_PORTRAIT_NAMES;

export const RUNTIME_PORTRAITS: Readonly<Record<RuntimeKind, string>> = catalog.runtimes;

const portraitAssets = import.meta.glob<string>("../assets/agent-portraits/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

export const AVATAR_PORTRAITS: Partial<Record<AvatarPortraitId, string>> = Object.fromEntries(
  Object.keys(AVATAR_PORTRAIT_NAMES).flatMap((id) => {
    const url = portraitAssets[`../assets/agent-portraits/${id}.webp`];
    return url ? [[id, url]] : [];
  }),
);

export const AVATAR_PORTRAIT_IDS = Object.keys(AVATAR_PORTRAITS) as AvatarPortraitId[];
export const NEUTRAL_AVATAR_PORTRAIT = neutralPortrait;

export function defaultPortraitId(runtime?: RuntimeKind): AvatarPortraitId | null {
  const id = runtime ? RUNTIME_PORTRAITS[runtime] : "gpt";
  return isPortraitId(id) && AVATAR_PORTRAITS[id] ? id : null;
}

function isPortraitId(id: string | undefined): id is AvatarPortraitId {
  return id !== undefined && Object.hasOwn(AVATAR_PORTRAIT_NAMES, id);
}

export function portraitImage(id: AvatarPortraitId | null): string {
  return (id ? AVATAR_PORTRAITS[id] : undefined) ?? NEUTRAL_AVATAR_PORTRAIT;
}

/** A marker is only attached by the server for saved pre-catalog portraits. */
export function legacyPortraitImage(tag: string | undefined): string | undefined {
  if (tag === "retired") return NEUTRAL_AVATAR_PORTRAIT;
  return isPortraitId(tag) ? portraitImage(tag) : undefined;
}
