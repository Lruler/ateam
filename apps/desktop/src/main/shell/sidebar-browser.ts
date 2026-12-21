import { signInPopup } from "./browser-sign-in";
import { randomUUID } from "node:crypto";
import { WebContentsView, type BrowserWindow, type Session } from "electron";
import type { SidebarBrowserCommand, SidebarBrowserState } from "@ateam/shared";

type Bounds = Extract<SidebarBrowserCommand, { op: "mount" }>["bounds"];

export function placeView(owner: BrowserWindow, view: WebContentsView, bounds: Bounds) {
  if (owner.isDestroyed() || view.webContents.isDestroyed()) return;
  if (!bounds) {
    view.setVisible(false);
    return;
  }
  const factor = owner.webContents.getZoomFactor();
  const { width, height } = owner.getContentBounds();
  const x = Math.ceil(bounds.x * factor),
    y = Math.ceil(bounds.y * factor);
  const w = Math.min(width - x, Math.floor(bounds.width * factor));
  const h = Math.min(height - y, Math.floor(bounds.height * factor));
  if (w < 2 || h < 2) {
    view.setVisible(false);
    return;
  }
  view.setBounds({ x, y, width: w, height: h });
  view.setVisible(true);
}

// No task sees the page until a user selects this exact document in the trusted panel.
export type SidebarLoan = {
  view: WebContentsView;
  valid(): boolean;
  release(): void;
};
export class SidebarBrowser {
  private view?: WebContentsView;
  private owner?: BrowserWindow;
  private id?: string;
  private profile?: string;
  private documentKey = randomUUID();
  private shared = false;
  private closeAfterLoan = false;
  private login?: ReturnType<typeof signInPopup>;
  private restore?: () => void;
  private publish?: () => void;
  private failed = false;
  candidate() {
    const wc = this.view?.webContents;
    if (
      !wc ||
      !this.profile ||
      this.shared ||
      this.login?.active() ||
      this.failed ||
      wc.isDestroyed() ||
      wc.isLoadingMainFrame() ||
      wc.debugger.isAttached() ||
      !this.outside(wc.getURL())
    )
      return;
    return { key: this.documentKey, origin: new URL(wc.getURL()).origin, profileId: this.profile };
  }
  borrow(key: string): SidebarLoan {
    if (!this.view || this.candidate()?.key !== key) throw Error("stale_page");
    const view = this.view;
    this.shared = true;
    view.setVisible(false);
    this.publish?.();
    return {
      view,
      valid: () => this.view === view && this.documentKey === key && this.shared,
      release: () => {
        if (this.view !== view) return;
        this.shared = false;
        if (this.closeAfterLoan) return this.close();
        this.documentKey = randomUUID();
        if (!view.webContents.isDestroyed()) {
          this.restore?.();
          this.publish?.();
        }
      },
    };
  }
  constructor(
    private readonly outside: (url: string) => boolean,
    private readonly sessionFor: (profile: string) => Session,
    private readonly accountChanged: (profile: string) => void,
  ) {}
  using(profile: string) {
    return this.profile === profile;
  }
  close() {
    const view = this.view,
      owner = this.owner;
    this.login?.dispose();
    this.login = undefined;
    this.view = undefined;
    this.id = undefined;
    this.owner = undefined;
    this.profile = undefined;
    this.shared = false;
    this.closeAfterLoan = false;
    this.failed = false;
    this.publish = undefined;
    this.restore = undefined;
    if (!view) return;
    if (owner && !owner.isDestroyed()) owner.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }
  run(cmd: SidebarBrowserCommand, owner: BrowserWindow, defaultProfile: string) {
    if (this.shared && cmd.op !== "close") {
      if (cmd.op === "mount") return;
      throw Error("page_shared");
    }
    if (cmd.op === "navigate") {
      if (!this.outside(cmd.url) || !/^https?:\/\//i.test(cmd.url)) throw Error("invalid_site");
      if (!this.view || this.id !== cmd.id || this.owner !== owner) {
        const profile = cmd.profileId ?? defaultProfile;
        const session = this.sessionFor(profile);
        this.close();
        this.open(owner, cmd.id, profile, session);
      }
      void this.view!.webContents.loadURL(cmd.url).catch(() => {}); // did-fail-load supplies the navigation result
      return;
    }
    if (!this.view || cmd.id !== this.id || owner !== this.owner) return;
    const wc = this.view.webContents;
    switch (cmd.op) {
      case "close":
        if (this.shared) this.closeAfterLoan = true;
        else this.close();
        break;
      case "mount":
        placeView(owner, this.view, cmd.bounds);
        break;
      case "reload":
        wc.reload();
        break;
      case "back":
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        break;
      case "forward":
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        break;
    }
  }
  private open(owner: BrowserWindow, id: string, profile: string, session: Session) {
    const view = new WebContentsView({
      webPreferences: {
        session,
        nodeIntegration: false,
        sandbox: true,
        contextIsolation: true,
        webSecurity: true,
        disableDialogs: true,
      },
    });
    const wc = view.webContents;
    this.id = id;
    this.owner = owner;
    this.view = view;
    this.profile = profile;
    this.documentKey = randomUUID();
    view.setVisible(false);
    owner.contentView.addChildView(view);
    let url = "";
    const send = () => {
      if (
        this.view !== view ||
        owner.isDestroyed() ||
        wc.isDestroyed() ||
        owner.webContents.isDestroyed()
      )
        return;
      const nav = wc.navigationHistory;
      owner.webContents.send("browser:sidebar-state", {
        id,
        url,
        failed: this.failed,
        shared: this.shared,
        loading: wc.isLoadingMainFrame(),
        back: nav.canGoBack(),
        forward: nav.canGoForward(),
      } satisfies SidebarBrowserState);
    };
    this.publish = send;
    const login = (this.login = signInPopup(
      wc,
      owner,
      this.outside,
      () => this.view === view && view.getVisible() && !this.shared,
      () => this.accountChanged(profile),
    ));
    this.restore = () =>
      wc.setWindowOpenHandler(({ url: href, postBody }) => {
        const popup = login.open(href);
        if (popup) return popup;
        if (!postBody && this.outside(href) && /^https?:\/\//i.test(href))
          setImmediate(() => {
            if (this.view === view && !this.shared && !wc.isDestroyed())
              void wc.loadURL(href).catch(() => {});
          });
        return { action: "deny" };
      });
    this.restore();
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("will-navigate", (event, href) => {
      if (!this.outside(href)) event.preventDefault();
    });
    wc.on("will-redirect", (event, href) => {
      if (!this.outside(href)) event.preventDefault();
    });
    wc.on("did-start-navigation", (event) => {
      if (!event.isMainFrame || this.view !== view) return;
      this.documentKey = randomUUID();
      if (!this.outside(event.url)) return;
      url = event.url;
      this.failed = false;
      if (/\/(login|logout|sign[-_]?in|sign[-_]?out|switch[-_]?account)(?:[/?#]|$)/i.test(url))
        this.accountChanged(profile);
      send();
    });
    const committed = (href: string) => {
      if (this.view !== view) return;
      this.documentKey = randomUUID();
      if (this.outside(href)) {
        url = href;
        this.failed = false;
        send();
      }
    };
    wc.on("did-navigate", (_, href) => committed(href));
    wc.on("did-navigate-in-page", (_, href, main) => {
      if (main) committed(href);
    });
    wc.on("did-fail-load", (_, code, _desc, href, main) => {
      if (!main || code === -3 || this.view !== view) return;
      if (this.outside(href)) url = href;
      this.failed = true;
      view.setVisible(false);
      send();
    });
    wc.on("did-stop-loading", send);
    wc.on("render-process-gone", () => {
      if (this.view !== view) return;
      this.failed = true;
      view.setVisible(false);
      send();
    });
  }
}
