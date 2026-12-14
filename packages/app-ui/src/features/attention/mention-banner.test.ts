import { describe, expect, it } from "vitest";
import { readableExcerpt } from "./mention-banner";

describe("readableExcerpt", () => {
  it("renders historical participant mentions in notifications", () => {
    expect(readableExcerpt("<silverhand://human/Ruler>，请确认")).toBe("@Ruler，请确认");
  });

  it("reads references and locators as the names their chips show", () => {
    expect(
      readableExcerpt(
        "<ateam://agent/Norman> see <ateam://workspace/ateam/ui%20polish> in <ateam://workspace/ateam>",
      ),
    ).toBe("@Norman see #ui polish in ateam");
  });

  it("keeps anything it cannot parse as written", () => {
    expect(readableExcerpt("<ateam://nope/x> and plain <b>")).toBe(
      "<ateam://nope/x> and plain <b>",
    );
  });

  it("keeps a DM locator as written", () => {
    expect(readableExcerpt("<ateam://dm/a/b>")).toBe("<ateam://dm/a/b>");
  });
});
