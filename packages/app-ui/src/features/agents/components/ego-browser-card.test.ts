import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EgoBrowserSetupResult } from "@silverhand/client";
import { t } from "@/lib/i18n";
import { EgoBrowserCard, profilePickerOptions } from "./ego-browser-card";

const { getPlatform } = vi.hoisted(() => ({ getPlatform: vi.fn() }));
vi.mock("@/platform", () => ({ getPlatform }));

function render(state?: EgoBrowserSetupResult): string {
  const client = new QueryClient();
  if (state) client.setQueryData(["local-ego-browser"], state);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(EgoBrowserCard)),
  );
}

describe("local Ego Lite setup", () => {
  it("keeps the setup controls off unavailable clients", () => {
    getPlatform.mockReturnValue({});
    expect(render()).toBe("");
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    expect(
      render({
        supported: false,
        installed: false,
        defaultBrowser: "chrome",
        enabled: false,
        profileId: null,
      }),
    ).toBe("");
  });

  it("requires explicit setup before presenting the Chrome import action", () => {
    const setup = vi.fn();
    getPlatform.mockReturnValue({ egoBrowserSetup: setup });
    const html = render({
      supported: true,
      installed: false,
      defaultBrowser: "ego",
      enabled: false,
      profileId: null,
    });
    expect(html).toContain(t("agents.egoBrowserPrepare"));
    expect(html).not.toContain(t("agents.egoBrowserImportFromChrome"));
    expect(setup).not.toHaveBeenCalled();
  });

  it("shows Ego as the pending default and keeps Chrome selectable without an Ego profile", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render({
      supported: true,
      installed: true,
      defaultBrowser: "ego",
      enabled: false,
      profileId: null,
    });
    expect(html).toContain(t("agents.egoBrowserSetupRequired"));
    expect(html).toContain(t("agents.egoBrowserLoadProfiles"));
    expect(html).toContain(t("agents.egoBrowserUseChrome"));
  });

  it("shows an explicit Chrome default while keeping Ego profile setup available", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render({
      supported: true,
      installed: true,
      defaultBrowser: "chrome",
      enabled: false,
      profileId: null,
    });
    expect(html).toContain(t("agents.egoBrowserChromeDefault"));
    expect(html).toContain(t("agents.egoBrowserLoadProfiles"));
    expect(html).not.toContain(t("agents.egoBrowserUseChrome"));
  });

  it("shows when Ego is the background default and leaves a Chrome action", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render({
      supported: true,
      installed: true,
      defaultBrowser: "ego",
      enabled: true,
      profileId: "Default",
    });
    expect(html).toContain(t("agents.egoBrowserDefault"));
    expect(html).toContain(t("agents.egoBrowserUseChrome"));
    expect(html).toContain(t("agents.egoBrowserImportFromChrome"));
    expect(html).not.toContain(t("agents.egoBrowserImportDetails"));
  });

  it("reports a missing runtime and lets the user prepare it again or switch to Chrome", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render({
      supported: true,
      installed: false,
      defaultBrowser: "ego",
      enabled: true,
      profileId: "Default",
    });
    expect(html).toContain(t("agents.egoBrowserRuntimeMissing"));
    expect(html).not.toContain(t("agents.egoBrowserDefault"));
    expect(html).toContain(t("agents.egoBrowserPrepare"));
    expect(html).toContain(t("agents.egoBrowserUseChrome"));
  });

  it("shows a recovery action instead of reporting an unconfigured browser for an invalid selection", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render({
      supported: true,
      installed: true,
      defaultBrowser: "ego",
      enabled: false,
      profileId: null,
      selectionInvalid: true,
    });
    expect(html).toContain(t("agents.egoBrowserSelectionInvalid"));
    expect(html).not.toContain(t("agents.egoBrowserSetupRequired"));
    expect(html).toContain(t("agents.egoBrowserResetToChrome"));
    expect(html).toContain(t("agents.egoBrowserLoadProfiles"));
  });

  it("disambiguates profiles with the same name and labels unnamed profiles by ID", () => {
    expect(
      profilePickerOptions([
        { id: "Default", name: "Work" },
        { id: "Profile 1", name: "Work " },
        { id: "Profile 2", name: "" },
        { id: "Profile 3", name: "Personal" },
      ]),
    ).toEqual([
      { id: "Default", name: "Work · Default" },
      { id: "Profile 1", name: "Work · Profile 1" },
      { id: "Profile 2", name: "Profile 2" },
      { id: "Profile 3", name: "Personal" },
    ]);
  });

  it("keeps confirmed imports recoverable when the profile list needs a refresh", () => {
    getPlatform.mockReturnValue({ egoBrowserSetup: vi.fn() });
    const html = render({
      supported: true,
      installed: true,
      defaultBrowser: "ego",
      enabled: false,
      profileId: null,
      importedProfileId: "Profile 3",
    });
    expect(html).toContain(t("agents.egoBrowserImportedRefresh"));
    expect(html).toContain(t("agents.egoBrowserReloadProfiles"));
    expect(html).not.toContain(t("agents.egoBrowserUseForTasks"));
  });
});
