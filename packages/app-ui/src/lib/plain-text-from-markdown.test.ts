import { describe, expect, it } from "vitest";
import { plainTextFromMarkdown } from "./plain-text-from-markdown";

describe("plainTextFromMarkdown", () => {
  it("reads references and locators as the names a message shows", () => {
    expect(plainTextFromMarkdown("<ateam://human/shiki> done, cc <ateam://agent/Alice>")).toBe(
      "@shiki done, cc @Alice",
    );
    expect(plainTextFromMarkdown("<silverhand://human/Ruler>，我又重新检测了")).toBe(
      "@Ruler，我又重新检测了",
    );
    expect(plainTextFromMarkdown("see <ateam://workspace/ateam/ui%20polish>")).toBe(
      "see #ui polish",
    );
    expect(plainTextFromMarkdown("in <ateam://workspace/ateam>")).toBe("in ateam");
    expect(plainTextFromMarkdown("<ateam://dm/Cindy/shiki/abc>")).toBe("@Cindy, @shiki");
  });

  it("drops emphasis and code marks", () => {
    expect(plainTextFromMarkdown("commit **`266ab4837`** landed")).toBe("commit 266ab4837 landed");
  });

  it("leaves a reference cut off by the length cap as written", () => {
    expect(plainTextFromMarkdown("hi <ateam://hum")).toBe("hi <ateam://hum");
  });
});
