import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "@/lib/i18n";
import { MobileHeader, MobileTabBar } from "./mobile-shell";

const h = vi.hoisted(() => ({
  target: null as null | HTMLSpanElement,
  canBack: true,
  windowChrome: false,
  back: vi.fn(),
  portal: vi.fn((node: unknown, target: unknown) => ({ node, target })),
}));
vi.mock("react-dom", () => ({ createPortal: h.portal }));
vi.mock("./mobile-header-slot", () => ({
  useMobileHeaderTarget: () => h.target,
  useMobileHeaderActionRef: () => null,
}));
vi.mock("@/platform", () => ({ getPlatform: () => ({ shell: h.windowChrome ? {} : undefined }) }));
vi.mock("./native-page-bar", () => ({ useNativeBarPlatform: () => false }));
vi.mock("@/navigation/page-bar", () => ({ usePageBarClaim: () => {} }));
vi.mock("@/navigation/provider", () => ({
  useNavigationDriver: () => ({ back: h.back, canBack: h.canBack, tab: "me", selectTab: vi.fn() }),
}));
vi.mock("@/router", () => ({ useRouteState: () => ({ section: "activity" }), useNav: vi.fn() }));
vi.mock("@/components/menus/app-context-menu", () => ({
  AppDropdownMenu: () => null,
  AppDropdownMenuItem: () => null,
}));

it("uses the page's header at a root without adding another title bar", () => {
  h.target = {} as HTMLSpanElement;
  h.canBack = false;
  MobileHeader({});
  expect(h.portal).toHaveBeenLastCalledWith(null, h.target);
});

it("keeps guarded back behavior when presenting back inside a page header", () => {
  h.target = {} as HTMLSpanElement;
  h.canBack = true;
  MobileHeader({});
  (h.portal.mock.lastCall![0] as { props: { onClick: () => void } }).props.onClick();
  expect(h.back).toHaveBeenCalledOnce();
});

it("keeps the shell header for pages without their own navigation slot", () => {
  h.target = null;
  const header = MobileHeader({});
  expect(header?.type).toBe("header");
});

it("omits the redundant sidebar heading while retaining page headers", () => {
  h.target = null;
  expect(MobileHeader({ hideFallback: true })).toBeNull();
});

it("leaves a scoped member page to render its own header while retaining the desktop drag region", () => {
  h.target = null;
  h.canBack = true;
  expect(MobileHeader({ pageHasOwnHeader: true })).toBeNull();
  h.windowChrome = true;
  try {
    const html = renderToStaticMarkup(createElement(MobileHeader, { pageHasOwnHeader: true }));
    expect(html).toContain("-webkit-app-region:drag");
    expect(html).toContain("mobile-header-trailing");
    expect(html).not.toContain("mobile-header-title");
    expect(html).not.toContain("mobile-back");
  } finally {
    h.windowChrome = false;
  }
});

it("keeps reminders on Chats and highlights Tasks for a project opened from Me", () => {
  const html = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ["/projects"] },
      createElement(MobileTabBar, { dots: { chat: true, activity: true }, avatarObjectUrl: null }),
    ),
  );
  expect(html.match(/<button /g)).toHaveLength(3);
  expect(html.match(/mobile-attention/g)).toHaveLength(1);
  expect(html).toMatch(new RegExp('aria-current="page"[^>]*>[\\s\\S]*?' + t("ui.tasks")));
  expect(html).toContain(">" + t("ui.chats") + "<");
  expect(html).not.toContain(">" + t("ui.activity") + "<");
});
