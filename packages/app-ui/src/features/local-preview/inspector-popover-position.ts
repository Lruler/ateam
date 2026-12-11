import type { LocalPreviewBounds } from "@silverhand/client";

export function inspectorPopoverPosition(
  anchor: LocalPreviewBounds,
  viewport: { width: number; height: number },
  popup: { width: number; height: number },
) {
  const margin = 10;
  const clamp = (value: number, end: number) => Math.max(margin, Math.min(value, end - margin));
  const center = (anchor.x + anchor.width / 2) * viewport.width;
  const top = anchor.y * viewport.height;
  const bottom = (anchor.y + anchor.height) * viewport.height;
  const below = bottom + margin + popup.height <= viewport.height - margin;
  const above = top - margin - popup.height >= margin;
  const y =
    !below && (above || top > viewport.height - bottom)
      ? top - margin - popup.height
      : bottom + margin;
  return {
    left: clamp(center - popup.width / 2, viewport.width - popup.width),
    top: clamp(y, viewport.height - popup.height),
  };
}
