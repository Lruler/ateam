export function clampRatio(ratio: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, ratio));
}

/** Keep both panes useful when they fit. In a narrower container, share the
 * shortfall in proportion to the requested minimum widths. */
export function splitPaneBounds(
  width: number,
  minRatio: number,
  maxRatio: number,
  minLeftWidth: number,
  minRightWidth: number,
): { min: number; max: number } {
  if (width <= 0) return { min: minRatio, max: maxRatio };

  const minimum = minLeftWidth + minRightWidth;
  if (minimum > width) {
    const ratio = minLeftWidth / minimum;
    return { min: ratio, max: ratio };
  }

  const left = minLeftWidth / width;
  const right = 1 - minRightWidth / width;
  return {
    min: clampRatio(minRatio, left, right),
    max: clampRatio(maxRatio, left, right),
  };
}
