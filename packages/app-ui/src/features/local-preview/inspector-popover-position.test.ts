import { describe, expect, it } from "vitest";
import { inspectorPopoverPosition } from "./inspector-popover-position";

describe("positioning the Inspector next to a selected element", () => {
  const popup = { width: 320, height: 160 };
  const viewport = { width: 480, height: 360 };

  it("fits below a selection near the top", () => {
    expect(
      inspectorPopoverPosition({ x: 0.4, y: 0.1, width: 0.2, height: 0.1 }, viewport, popup),
    ).toEqual({ left: 80, top: 82 });
  });

  it("flips above and keeps its right edge in the viewport", () => {
    expect(
      inspectorPopoverPosition({ x: 0.88, y: 0.8, width: 0.09, height: 0.05 }, viewport, popup),
    ).toEqual({ left: 150, top: 118 });
  });
});
