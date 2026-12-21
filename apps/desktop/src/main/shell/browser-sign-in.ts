import { BrowserWindow, type WebContents } from "electron";

// Only a recent manual gesture may open a separate sign-in window. Keep the
// native opener for providers that notify the requesting page on completion.
// Never add the child to the task's page list or attach a driver to it.
export function signInPopup(
  wc: WebContents,
  parent: BrowserWindow,
  outside: (address: string) => boolean,
  manual: () => boolean,
  onAccountChange: () => void,
) {
  let gestureUntil = 0;
  let child: BrowserWindow | undefined;
  const mouse = (_: Electron.Event, input: Electron.MouseInputEvent) => {
    if (input.type === "mouseDown" && manual()) gestureUntil = performance.now() + 1200;
  };
  const key = (_: Electron.Event, input: Electron.Input) => {
    if (input.type === "keyDown" && input.key === "Enter" && manual())
      gestureUntil = performance.now() + 1200;
  };
  wc.on("before-mouse-event", mouse);
  wc.on("before-input-event", key);
  const allowed = (href: string) => href.startsWith("https://") && outside(href);
  function open(href: string): Electron.WindowOpenHandlerResponse | undefined {
    if (!allowed(href) || !manual() || performance.now() > gestureUntil || child) return;
    const url = new URL(href);
    if (
      !/^(login|auth|accounts|sso|idp)\./i.test(url.hostname) &&
      !/(?:^|\/)(?:oauth2?|authorize|sso|login|sign[-_]?in|saml2?)(?:\/|$)/i.test(url.pathname)
    )
      return;
    gestureUntil = 0;
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        parent,
        modal: true,
        show: false,
        width: 560,
        height: 700,
        frame: true,
        title: url.origin,
        fullscreenable: false,
        webPreferences: {
          session: wc.session,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          disableDialogs: true,
          webviewTag: false,
        },
      },
      createWindow(options) {
        const login = new BrowserWindow(options);
        child = login;
        const page = login.webContents;
        page.setWindowOpenHandler(() => ({ action: "deny" }));
        login.on("page-title-updated", (event) => event.preventDefault());
        page.on("will-attach-webview", (event) => event.preventDefault());
        page.on("will-navigate", (event, address) => {
          if (!allowed(address)) event.preventDefault();
        });
        page.on("will-redirect", (event, address) => {
          if (!allowed(address)) event.preventDefault();
        });
        page.on("did-navigate", (_, address) => {
          if (allowed(address)) login.setTitle(new URL(address).origin);
          else if (!login.isDestroyed()) login.destroy();
        });
        login.once("closed", () => {
          child = undefined;
        });
        onAccountChange();
        login.show();
        return page;
      },
    };
  }
  const dispose = () => {
    if (!wc.isDestroyed()) {
      wc.off("before-mouse-event", mouse);
      wc.off("before-input-event", key);
      wc.off("destroyed", dispose);
    }
    if (child && !child.isDestroyed()) child.destroy();
  };
  wc.once("destroyed", dispose);
  return { open, dispose, active: () => !!child };
}
