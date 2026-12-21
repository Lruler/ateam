import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "@/lib/i18n";
import { CurrentChromeCard } from "./current-chrome-card";

describe("default Browser Use capability", () => {
  it("is independent of profile configuration and does not claim a live connection", () => {
    const html = renderToStaticMarkup(React.createElement(CurrentChromeCard));
    expect(html).toContain(t("agents.browserUseTitle"));
    expect(html).toContain(t("agents.browserUseDefault"));
    expect(html).toMatch(/<details[^>]*><summary/);
    expect(html).not.toMatch(/<details[^>]*\bopen(?:\s|=|>)/);
    expect(html).toContain(t("agents.browserUseConnectionHelp"));
    expect(html).toContain(t("agents.browserUseStatus"));
    expect(html).not.toContain("chrome-setup");
    expect(html).toContain("chrome://inspect/#remote-debugging");
    expect(html).toContain(t("agents.browserUseDescription"));
  });
});
