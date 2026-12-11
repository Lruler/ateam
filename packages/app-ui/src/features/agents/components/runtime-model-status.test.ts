import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { RuntimeKind } from "@silverhand/shared";
import { RuntimeModelStatus } from "./runtime-model-status";
import { t } from "@/lib/i18n";
const catalog = {
  enabled: true,
  isFetching: false,
  isError: false,
  hasLoaded: true,
  suggestions: ["model"],
  refresh: vi.fn(),
};
it.each<RuntimeKind>(["claude", "trae", "codex", "pi", "grok", "opencode"])(
  "shows discovery status and refresh for %s",
  (runtime) => {
    const html = renderToStaticMarkup(
      React.createElement(RuntimeModelStatus, { runtime, catalog }),
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(t("agents.refreshModels"));
    expect(html).not.toMatch(/\sdisabled(?:=|>)/u);
  },
);
it("keeps unsupported runtimes quiet", () => {
  expect(
    renderToStaticMarkup(React.createElement(RuntimeModelStatus, { runtime: "cursor", catalog })),
  ).toBe("");
});
