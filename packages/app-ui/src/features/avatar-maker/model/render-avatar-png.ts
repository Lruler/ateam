import { AVATAR_PORTRAITS } from "@/lib/agent-portraits";
import type { PortraitAvatarConfig } from "./avatar-portraits";

// Keep the export crisp at the largest profile size on a 3x screen.
const PNG_SIZE = 512;

export async function renderAvatarPng(
  config: PortraitAvatarConfig,
  size = PNG_SIZE,
): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;

  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("canvas unavailable");
  }

  const image = new Image();
  const source = config.character && AVATAR_PORTRAITS[config.character];
  if (!source) throw new Error("No character selected");
  image.src = source;
  await image.decode();
  context.drawImage(image, 0, 0, size, size);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));

  if (!blob) {
    throw new Error("png encode failed");
  }

  return new File([blob], "avatar.png", { type: "image/png" });
}
