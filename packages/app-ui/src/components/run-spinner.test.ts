import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RunSpinner } from "./run-spinner";

// The glyph is shared by the composer activity line (decorative, the row is
// already labelled) and the conversation title bar (stands alone, so it must
// name itself). `createDrawnIcon` only hides an unlabelled icon, so a caller
// that passes an undefined label must still land on `aria-hidden`.

describe("RunSpinner accessibility", () => {
  it("names itself when it stands alone", () => {
    const html = renderToStaticMarkup(React.createElement(RunSpinner, { label: "Agents working" }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Agents working"');
    expect(html).not.toContain("aria-hidden");
  });

  it("stays decorative inside an already labelled row", () => {
    const html = renderToStaticMarkup(React.createElement(RunSpinner));
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("aria-label");
  });

  it("always spins unless the user prefers reduced motion", () => {
    const html = renderToStaticMarkup(React.createElement(RunSpinner, { className: "size-3" }));
    expect(html).toContain("animate-spin");
    expect(html).toContain("1.8s");
    expect(html).toContain("motion-reduce:animate-none");
    expect(html).toContain("size-3");
  });
});
