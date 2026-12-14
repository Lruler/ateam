import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EgoBrowserSetupResult } from "@ateam/client";
import { t } from "@/lib/i18n";
import { EgoBrowserCard } from "./ego-browser-card";

const { getPlatform } = vi.hoisted(() => ({ getPlatform: vi.fn() }));
vi.mock("@/platform", () => ({ getPlatform }));

function render(state?: Partial<EgoBrowserSetupResult>): string {
  const client = new QueryClient();
  if (state) {
    client.setQueryData(["local-ego-browser"], {
      supported: true,
      installed: true,
      defaultBrowser: "ego",
      enabled: false,
      ...state,
    });
  }
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(EgoBrowserCard)),
  );
}

describe("local Ego Lite setup", () => {
  it("keeps the setup controls off unavailable clients", () => {
    getPlatform.mockReturnValue({});
    expect(render()).toBe("");
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    expect(render({ supported: false })).toBe("");
  });

  it.each([true, false])("offers the same single enable action with installed=%s", (installed) => {
    const setup = vi.fn();
    getPlatform.mockReturnValue({ egoBrowserSetup: setup });
    const html = render({ installed });
    expect(html).toContain(t("agents.egoBrowserSetupRequired"));
    expect(html).toContain(t("agents.egoBrowserEnable"));
    expect(html).toContain(t("agents.egoBrowserUseChrome"));
    expect(html).not.toMatch(/<select|<ol|<input/);
    expect(setup).not.toHaveBeenCalled();
  });

  it("shows the current backend and its available alternative", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const chrome = render({ defaultBrowser: "chrome" });
    expect(chrome).toContain(t("agents.egoBrowserChromeDefault"));
    expect(chrome).toContain(t("agents.egoBrowserEnable"));
    expect(chrome).not.toContain(t("agents.egoBrowserUseChrome"));

    const ego = render({ enabled: true });
    expect(ego).toContain(t("agents.egoBrowserDefault"));
    expect(ego).toContain(t("agents.egoBrowserUseChrome"));
    expect(ego).not.toContain(t("agents.egoBrowserEnable"));
  });

  it.each([
    [{ installed: false, enabled: true }, "agents.egoBrowserRuntimeMissing"],
    [{ selectionInvalid: true }, "agents.egoBrowserSelectionInvalid"],
  ] as const)("reuses the enable action to recover %s", (state, statusLabel) => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render(state);
    expect(html).toContain(t(statusLabel));
    expect(html).toContain(t("agents.egoBrowserEnable"));
    expect(html).not.toContain(t("agents.egoBrowserDefault"));
  });
});
