import { isWorkPath } from "@/navigation/work-views";
import { showsTabBar } from "@/navigation/presentation";
import { useLocation } from "react-router-dom";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useMobileHeaderActionRef, useMobileHeaderTarget } from "./mobile-header-slot";
import { getPlatform } from "@/platform";
import type { CSSProperties } from "react";
import { ChatsIcon, ChevronLeftIcon, FolderIcon } from "@/icons";
import { UserAvatar } from "@/components/user-avatar";
import { AVATAR_PX } from "@/components/avatar-scale";
import { useNavigationDriver } from "@/navigation/provider";
import { usePageBarClaim } from "@/navigation/page-bar";
import { useNativeBarPlatform } from "./native-page-bar";
import { useRouteState } from "@/router";
import type { AppSection } from "./nav-rail";
import { t } from "@/lib/i18n";

/** The section's header, for a page that draws none: Back and the section
 * name. With a native bar it is the bar's fallback, which a page's own
 * declaration replaces. */
export function MobileHeader({
  hideFallback = false,
  pageHasOwnHeader = false,
}: {
  hideFallback?: boolean;
  pageHasOwnHeader?: boolean;
}) {
  const native = useNativeBarPlatform();
  const target = useMobileHeaderTarget();
  const actionRef = useMobileHeaderActionRef();
  const { back, canBack } = useNavigationDriver();
  const route = useRouteState();
  const windowChrome = Boolean(getPlatform().shell);
  const title =
    route.section === "members" && !route.memberScope
      ? t("ui.agents")
      : t(`ui.section.${route.section}`);
  usePageBarClaim(
    native ? { title, titleAction: null, actions: [], tabs: null, addTabs: null } : null,
    {},
    { fallback: true },
  );
  if (native) {
    return null;
  }
  const backButton = canBack ? (
    <button
      type="button"
      className="mobile-back no-drag focus-outline"
      aria-label={t("common.back")}
      onClick={back}
    >
      <span className="mobile-back-icon">
        <ChevronLeftIcon size={22} strokeWidth={2.25} />
      </span>
    </button>
  ) : null;
  if ((hideFallback || pageHasOwnHeader) && !windowChrome) return null;
  if (target && !windowChrome) return createPortal(backButton, target);
  return (
    <header
      className="mobile-header"
      style={
        windowChrome
          ? ({
              WebkitAppRegion: "drag",
              paddingLeft: "var(--titlebar-controls-safe-width)",
            } as CSSProperties)
          : undefined
      }
    >
      {!pageHasOwnHeader && (
        <>
          <span className="mobile-header-leading">{backButton}</span>
          <span className="mobile-header-title">{title}</span>
        </>
      )}
      <span ref={actionRef ?? undefined} className="mobile-header-trailing" />
    </header>
  );
}

export function MobileTabBar({
  dots,
  avatarObjectUrl,
}: {
  dots?: Partial<Record<AppSection, boolean>>;
  avatarObjectUrl: string | null;
}) {
  const navigation = useNavigationDriver();
  const location = useLocation();
  const visibleTab = isWorkPath(location.pathname) ? "tasks" : navigation.tab;
  useEffect(() => {
    void getPlatform().navigation?.badges({
      session: navigation.session,
      chat: dots?.chat,
      tasks: dots?.tasks,
    });
  }, [navigation.session, dots]);
  useEffect(() => {
    const native = getPlatform().navigation;
    if (!native) {
      return;
    }

    let cancelled = false;
    void readAvatarBase64(avatarObjectUrl).then((base64) => {
      if (!cancelled) {
        void native.avatar(base64).catch(() => {});
      }
    });

    return () => {
      cancelled = true;
    };
  }, [avatarObjectUrl]);
  if (getPlatform().navigation || !showsTabBar(location.pathname, location.search)) return null;
  return (
    <nav className="mobile-tabbar" aria-label={t("ui.mainNavigation")}>
      {(
        [
          { tab: "chat", label: t("ui.chats"), Icon: ChatsIcon },
          { tab: "tasks", label: t("ui.tasks"), Icon: FolderIcon },
        ] as const
      ).map(({ tab, label, Icon }) => (
        <button
          type="button"
          className="mobile-tab focus-outline"
          key={tab}
          aria-current={visibleTab === tab ? "page" : undefined}
          onClick={() => navigation.selectTab(tab, true)}
        >
          <span className="relative">
            <Icon size={20} />
            {dots?.[tab] && <span className="mobile-attention" aria-label={t("ui.unread")} />}
          </span>
          <span>{label}</span>
        </button>
      ))}
      <button
        type="button"
        className="mobile-tab focus-outline"
        aria-label={t("ui.me")}
        aria-current={visibleTab === "me" ? "page" : undefined}
        onClick={() => navigation.selectTab("me", true)}
      >
        <UserAvatar
          size={AVATAR_PX.sm}
          avatarObjectUrl={avatarObjectUrl}
          className="rounded-full"
        />
        <span>{t("ui.me")}</span>
      </button>
    </nav>
  );
}

/** Object URLs are local to this page, so native receives the pixels instead.
 * WKWebView cannot `fetch` a blob URL; an image element can still decode it. */
async function readAvatarBase64(objectUrl: string | null): Promise<string | undefined> {
  if (!objectUrl) {
    return undefined;
  }

  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();

    // Three times the native 26pt tab image keeps the bridge payload small.
    const side = 78;
    const scale = side / Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    canvas
      .getContext("2d")
      ?.drawImage(
        image,
        (side - image.naturalWidth * scale) / 2,
        (side - image.naturalHeight * scale) / 2,
        image.naturalWidth * scale,
        image.naturalHeight * scale,
      );
    return canvas.toDataURL("image/png").split(",")[1];
  } catch {
    return undefined;
  }
}
