import { describe, expect, it } from "vitest";
import { clampRatio, splitPaneBounds } from "./split-pane-width";

describe("splitPaneBounds", () => {
  it("preserves ratio-only callers", () => {
    expect(splitPaneBounds(900, 0.4, 0.67, 0, 0)).toEqual({ min: 0.4, max: 0.67 });
  });

  it("protects both panes when their minimum widths fit", () => {
    const width = 720;
    const bounds = splitPaneBounds(width, 0.46, 0.78, 380, 280);
    expect(clampRatio(0.1, bounds.min, bounds.max) * width).toBeCloseTo(380);
    expect((1 - clampRatio(0.99, bounds.min, bounds.max)) * width).toBeCloseTo(280);
  });

  it("makes room for both panes when the saved ratio is too wide for a smaller window", () => {
    const preferred = 0.75;
    const narrow = splitPaneBounds(700, 0.46, 0.78, 380, 280);
    const wide = splitPaneBounds(1200, 0.46, 0.78, 380, 280);
    expect(clampRatio(preferred, narrow.min, narrow.max)).toBeCloseTo(0.6);
    expect(clampRatio(preferred, wide.min, wide.max)).toBe(preferred);
  });

  it("shares a tight container without making either pane disappear", () => {
    const bounds = splitPaneBounds(550, 0.46, 0.78, 380, 280);
    expect(bounds.min).toBeCloseTo(380 / 660);
    expect(bounds.max).toBe(bounds.min);
  });
});
