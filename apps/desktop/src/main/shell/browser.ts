import { app, session, WebContentsView, BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import {
  BrowserReceipts,
  BrowserRuntime,
  NativeChrome,
  ScopedDriver,
  checkUrl,
  type Page,
} from "@ateam/host/browser-runtime";
import {
  BrowserPanelCommandSchema,
  SidebarBrowserCommandSchema,
  BrowserProfileActionSchema,
  type AgentPreviewHandler,
  type BrowserSetup,
} from "@ateam/shared";
import type { GuardedIpcRegistrar } from "../ipc/guarded-ipc.js";

import { SidebarBrowser, placeView, type SidebarLoan } from "./sidebar-browser";
import { signInPopup } from "./browser-sign-in";
import { WorkProfiles } from "./browser-profiles";
import { writeChromeCookies } from "./chrome-cookies";
import { readChromeCookiesOffThread } from "./chrome-cookie-reader";

const configured = new WeakSet<Electron.Session>();
function allowedSite(blocked: () => Array<string | null>) {
  const outside = (address: string) => {
    try {
      const target = checkUrl(address.replace(/^ws/, "http"));
      return !blocked().some((value) => value && new URL(value).origin === target.origin);
    } catch {
      return false;
    }
  };
  return outside;
}
function configureSession(isolated: Electron.Session, outside: (s: string) => boolean) {
  if (!configured.has(isolated)) {
    configured.add(isolated);
    isolated.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", (event) => event.preventDefault());
    isolated.webRequest.onBeforeRequest((request, reply) => {
      const inline = request.resourceType !== "mainFrame" && /^(data|blob):/.test(request.url);
      reply({ cancel: !inline && !outside(request.url) });
    });
  }
}
type TabGroup = {
  session: Electron.Session;
  pages: Page[];
  pending: number;
  closed: boolean;
  close: Set<() => void>;
};
export async function embeddedPage(
  owner: BrowserWindow,
  url: string,
  blocked: () => Array<string | null>,
  partition?: string,
  group?: TabGroup,
  loan?: SidebarLoan,
): Promise<Page> {
  const outside = allowedSite(blocked);
  if (!outside(url)) throw Error("invalid_site");
  const isolated =
    group?.session ??
    (partition
      ? session.fromPartition(partition)
      : session.fromPartition("browser-" + randomUUID(), { cache: false }));
  const tabs: TabGroup = group ?? {
    session: isolated,
    pages: [],
    closed: false,
    pending: 0,
    close: new Set(),
  };
  configureSession(isolated, outside);
  const view =
    loan?.view ??
    new WebContentsView({
      webPreferences: {
        session: isolated,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
        disableDialogs: true,
      },
    });
  const wc = view.webContents;
  let emit: Parameters<Page["events"]>[0] | undefined;
  let manual = false;
  const login = partition
    ? signInPopup(
        wc,
        owner,
        outside,
        () => manual && view.getVisible(),
        () => emit?.("account-navigation", {}),
      )
    : undefined;
  wc.setWindowOpenHandler((request) => {
    const popup = login?.open(request.url);
    if (popup) return popup;
    // Agent popups must be same-origin, without an opener or a form POST.
    if (
      !tabs.closed &&
      emit &&
      !request.postBody &&
      outside(request.url) &&
      new URL(request.url).origin === new URL(wc.getURL()).origin &&
      tabs.pages.length + tabs.pending < 8
    ) {
      tabs.pending++;
      void embeddedPage(owner, request.url, blocked, partition, tabs)
        .then((child) => {
          if (!tabs.closed) emit?.("tab-created", { index: tabs.pages.indexOf(child) });
        })
        .catch(() => {})
        .finally(() => tabs.pending--);
    }
    return { action: "deny" };
  });
  if (!loan) {
    wc.on("did-start-navigation", (details) => {
      if (
        partition &&
        details.isMainFrame &&
        /\/(login|logout|sign[-_]?in|sign[-_]?out|switch[-_]?account)(?:[/?#]|$)/i.test(details.url)
      )
        emit?.("account-navigation", {});
    });
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("will-navigate", (event, href) => {
      if (!outside(href)) event.preventDefault();
    });
    wc.setAudioMuted(true);
  }
  // Electron delivers debugger Input commands through the same hooks as physical
  // input. Permit a single matching event while that command is in flight.
  const pending = new Set<{ kind: string; type?: string; x?: number; y?: number; key?: string }>();
  const consume = (
    kind: string,
    type: string,
    match: (entry: { x?: number; y?: number; key?: string }) => boolean,
  ) => {
    const entry = [...pending].find(
      (item) => item.kind === kind && item.type === type && match(item),
    );
    return !!entry && pending.delete(entry);
  };
  const keyboard = (event: Electron.Event, input: Electron.Input) => {
    if (!manual && !consume("key", input.type, (e) => e.key === input.key)) event.preventDefault();
  };
  const mouse = (event: Electron.Event, input: Electron.MouseInputEvent) => {
    if (
      !manual &&
      !consume(
        "mouse",
        input.type,
        (e) => Math.abs(input.x - (e.x ?? -10)) <= 1 && Math.abs(input.y - (e.y ?? -10)) <= 1,
      )
    )
      event.preventDefault();
  };
  const contextMenu = (event: Electron.Event) => {
    if (!manual) event.preventDefault();
  };
  const message = (_event: Electron.Event, method: string, params: Record<string, unknown>) =>
    emit?.(method, params);
  const detached = () => emit?.("closed", {});
  wc.on("before-input-event", keyboard);
  wc.on("before-mouse-event", mouse);
  wc.on("context-menu", contextMenu);
  if (!loan) {
    view.setVisible(false);
    view.setBounds({ x: 0, y: 0, width: 1000, height: 820 });
    owner.contentView.addChildView(view);
  }
  let attached = false;
  const close = () => {
    tabs.close.delete(close);
    login?.dispose();
    if (loan) {
      if (!wc.isDestroyed()) {
        view.setVisible(false);
        wc.off("before-input-event", keyboard);
        wc.off("before-mouse-event", mouse);
        wc.off("context-menu", contextMenu);
        wc.debugger.off("message", message);
        wc.debugger.off("detach", detached);
        if (attached && wc.debugger.isAttached()) wc.debugger.detach();
      }
      loan.release();
      return;
    }
    if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
    if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
  };
  tabs.close.add(close);
  const dispose = async () => {
    if (tabs.closed) return;
    tabs.closed = true;
    for (const release of tabs.close) release();
    tabs.pages.length = 0;
    if (!partition) await isolated.clearStorageData().catch(() => {});
    else await isolated.cookies.flushStore().catch(() => {});
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!loan)
      await Promise.race([
        wc.loadURL(url),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("load_timeout")), 12000);
        }),
      ]);
    wc.debugger.attach("1.3");
    attached = true;
    const call = async (method: string, params: object = {}) => {
      // Use Electron's own surface for an unmounted view. CDP may wait forever
      // for a compositor frame when a persisted session opens in the background.
      if (method === "Page.captureScreenshot") {
        const image = await wc.capturePage();
        if (image.isEmpty()) throw Error("empty_frame");
        const { quality = 72, clip } = params as { quality?: number; clip?: { scale: number } };
        const width = Math.max(1, Math.round(image.getSize().width * (clip?.scale ?? 1)));
        return { data: image.resize({ width }).toJPEG(quality).toString("base64") };
      }
      if (method !== "Input.dispatchMouseEvent" && method !== "Input.dispatchKeyEvent")
        return wc.debugger.sendCommand(method, params);
      const { type, x, y, key } = params as { type: string; x?: number; y?: number; key?: string };
      const types: Record<string, string> = {
        mousePressed: "mouseDown",
        mouseReleased: "mouseUp",
        mouseMoved: "mouseMove",
        rawKeyDown: "keyDown",
      };
      const entry = {
        kind: method === "Input.dispatchMouseEvent" ? "mouse" : "key",
        type: types[type] ?? type,
        x,
        y,
        key,
      };
      pending.add(entry);
      try {
        return await wc.debugger.sendCommand(method, params);
      } finally {
        pending.delete(entry);
      }
    };
    const { targetInfo } = await call("Target.getTargetInfo");
    await call("Page.enable");
    // A background Chromium widget can acknowledge a mouse event but drop the
    // actual press unless it has logical focus. Do not steal native window focus.
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (
      tabs.closed ||
      (loan && !loan.valid()) ||
      ((group || loan) && new URL(wc.getURL()).origin !== new URL(url).origin)
    )
      throw Error("invalid_tab");
    const page: Page = {
      tabs: () => tabs.pages,
      signingIn: () => login?.active() ?? false,
      href: checkUrl(wc.getURL()).href,
      targetId: targetInfo.targetId,
      call,
      dispose,
      events: (listener) => {
        emit = listener;
        wc.debugger.on("message", message);
        wc.debugger.on("detach", detached);
      },
      mount: (bounds, human = false) => {
        manual = human && !!bounds;
        placeView(owner, view, bounds);
      },
    };
    tabs.pages.push(page);
    return page;
  } catch (e) {
    if (group) close();
    else await dispose();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function registerBrowser(
  ipc: GuardedIpcRegistrar,
  window: () => BrowserWindow | null,
  authorized: () => boolean,
  blocked: () => Array<string | null>,
  receiptsDir: string,
  viewer: () => string | undefined,
) {
  const chromeRoot = join(
    app.getPath("home"),
    "Library",
    "Application Support",
    "Google",
    "Chrome",
  );
  const chrome = new NativeChrome(chromeRoot);
  let profiles: WorkProfiles | undefined;
  const work = () => {
    const id = viewer();
    if (!id || !authorized()) throw Error("sign_in_required");
    return (profiles ??= new WorkProfiles(
      join(dirname(receiptsDir), "browser-profiles"),
      id,
      chromeRoot,
    ));
  };
  const clearing = new Set<string>();
  const importing = new Set<string>();
  const attempts = new Set<string>();
  const signIns = new Map<string, BrowserWindow>();
  const binary = join(
    app.isPackaged
      ? join(process.resourcesPath, "ateam-cli")
      : resolve(app.getAppPath(), "../../packages/cli/dist"),
    "agent-browser",
    "agent-browser",
  );
  const available = () =>
    access(binary, constants.X_OK).then(
      () => true,
      () => false,
    );
  const runtime = new BrowserRuntime({
    receipts: new BrowserReceipts(receiptsDir),
    chrome,
    work,
    sidebar: {
      candidate: () => sidebar.candidate(),
      borrow: async (key) => {
        const owner = window();
        const candidate = sidebar.candidate();
        if (!owner || owner.isDestroyed() || candidate?.key !== key) throw Error("stale_page");
        const partition = work().partition(candidate.profileId);
        const loan = sidebar.borrow(key);
        try {
          return await embeddedPage(owner, candidate.origin, blocked, partition, undefined, loan);
        } catch (error) {
          if (loan.valid()) loan.release();
          throw error;
        }
      },
    },
    embedded: (url, profileId) => {
      const owner = window();
      if (!owner || owner.isDestroyed()) throw Error("unavailable");
      if (
        profileId &&
        (clearing.has(profileId) || signIns.has(profileId) || importing.has(profileId))
      )
        throw Error("profile_busy");
      return embeddedPage(owner, url, blocked, profileId ? work().partition(profileId) : undefined);
    },
    changed: (id) => {
      const owner = window();
      if (owner && !owner.isDestroyed() && authorized())
        owner.webContents.send("browser:changed", id);
    },
    createDriver: (page, allowed) => new ScopedDriver(binary, page, allowed),
  });
  let generation = 0;
  const check = () => {
    if (!authorized()) throw Error("sign_in_required");
  };
  const outside = allowedSite(blocked);
  const sidebar = new SidebarBrowser(
    outside,
    (id) => {
      if (clearing.has(id) || signIns.has(id) || importing.has(id)) throw Error("profile_busy");
      const profile = session.fromPartition(work().partition(id));
      configureSession(profile, outside);
      return profile;
    },
    (id) => runtime.accountChanged(id),
  );
  ipc.handle("browser:sidebar", (_event, raw: unknown) => {
    check();
    const owner = window();
    if (!owner || owner.isDestroyed()) throw Error("unavailable");
    const cmd = SidebarBrowserCommandSchema.parse(raw);
    sidebar.run(cmd, owner, cmd.op === "navigate" ? work().activeId : "");
  });
  ipc.handle("browser:setup", async (_event, action: unknown): Promise<BrowserSetup> => {
    check();
    const started = generation;
    let extra: Partial<BrowserSetup> = {};
    if (typeof action === "object") {
      const cmd = BrowserProfileActionSchema.parse(action);
      const store = work();
      if (importing.size && cmd.kind !== "profiles" && cmd.kind !== "cancel_import")
        throw Error("profile_busy");
      if (cmd.kind === "cancel_import") {
        attempts.delete(cmd.attempt);
      } else if (cmd.kind === "import" && cmd.cookies) {
        if (process.platform !== "darwin") throw Error("chrome_cookies_unsupported");
        const pending = store.prepareImport(cmd);
        const { id } = pending;
        if (runtime.inUse(id) || sidebar.using(id) || clearing.has(id) || signIns.has(id))
          throw Error("profile_busy");
        if (pending.sites.some((site) => !outside(site))) throw Error("invalid_site");
        const attempt = cmd.attempt ?? randomUUID();
        attempts.add(attempt);
        const stillCurrent = () => {
          check();
          if (!attempts.has(attempt) || started !== generation || profiles !== store)
            throw Error("expired_session");
        };
        importing.add(id);
        let destination: Electron.Session | undefined;
        try {
          const batch = await readChromeCookiesOffThread(chromeRoot, cmd.source, pending.sites);
          stillCurrent();
          const profile = session.fromPartition(pending.partition);
          destination = profile;
          configureSession(profile, outside);
          const written = new Set<string>();
          pending.beforeCookieWrite();
          const cookieImport = await writeChromeCookies(
            batch,
            profile.cookies,
            stillCurrent,
            (cookie) => {
              // Cross-chat access requires a successful write for that exact host.
              written.add(new URL(cookie.url).hostname);
            },
          );
          if (!cookieImport.imported) throw Error("chrome_cookies_empty");
          extra = {
            ...pending.commit(cookieImport.failed ? new Set<string>() : written),
            cookieImport,
          };
          runtime.accountChanged(id);
        } catch (error) {
          // An uncommitted new profile must not leave orphaned credentials behind.
          if (destination && !pending.existing) await destination.clearData().catch(() => {});
          throw error;
        } finally {
          attempts.delete(attempt);
          importing.delete(id);
        }
      } else if (cmd.kind === "open") {
        const { id, site } = cmd;
        const outside = allowedSite(blocked);
        extra = store.setup(cmd);
        if (!outside(site) || !site.startsWith("https://")) throw Error("invalid_site");
        if (runtime.inUse(id) || sidebar.using(id) || clearing.has(id) || signIns.has(id))
          throw Error("profile_busy");
        const profile = session.fromPartition(store.partition(id));
        configureSession(profile, outside);
        // A human-only sign-in window. It never receives the Desktop preload or an agent driver.
        const login = new BrowserWindow({
          width: 980,
          height: 760,
          title: site,
          parent: window() ?? undefined,
          webPreferences: {
            session: profile,
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true,
            disableDialogs: true,
          },
        });
        signIns.set(id, login);
        login.once("closed", () => {
          signIns.delete(id);
          void profile.cookies.flushStore().catch(() => {});
        });
        login.on("page-title-updated", (event) => event.preventDefault());
        login.webContents.on("did-start-navigation", (event) => {
          if (event.isMainFrame && outside(event.url)) login.setTitle(new URL(event.url).origin);
        });
        const popup = signInPopup(
          login.webContents,
          login,
          outside,
          () => login.isVisible(),
          () => runtime.accountChanged(id),
        );
        login.webContents.setWindowOpenHandler(({ url }) => popup.open(url) ?? { action: "deny" });
        login.webContents.on("will-navigate", (event, url) => {
          if (!outside(url)) event.preventDefault();
        });
        try {
          await login.loadURL(site);
        } catch (error) {
          if (!login.isDestroyed()) login.destroy();
          throw error;
        }
      } else if (cmd.kind === "revoke") {
        extra = store.setup(cmd);
        await runtime.revokeProfile(cmd.id);
      } else if (cmd.kind === "import") {
        const pending = store.prepareImport(cmd);
        if (runtime.inUse(pending.id)) throw Error("profile_busy");
        extra = pending.commit();
      } else if (cmd.kind === "clear") {
        const { id } = cmd;
        if (runtime.inUse(id) || sidebar.using(id) || clearing.has(id) || signIns.has(id))
          throw Error("profile_busy");
        const profile = session.fromPartition(store.partition(id));
        clearing.add(id);
        try {
          extra = store.setup(cmd);
          await profile.closeAllConnections();
          await profile.clearData();
          await profile.clearAuthCache();
        } finally {
          clearing.delete(id);
        }
      } else extra = store.setup(cmd);
    } else if (action === "connect") {
      if (process.platform !== "darwin") throw Error("unsupported");
      try {
        await chrome.connect();
      } catch {
        throw Error("chrome_unavailable");
      }
    } else if (action === "disconnect") chrome.disconnect();
    else if (action !== "status") throw Error("unknown_action");
    const driverAvailable = await available();
    check();
    if (started !== generation) throw Error("expired_session");
    return {
      ...extra,
      connected: chrome.connected,
      supported: process.platform === "darwin",
      available: driverAvailable,
    };
  });
  ipc.handle("browser:panel", async (_event, command: unknown) => {
    check();
    const started = generation;
    const result = await runtime.panel(BrowserPanelCommandSchema.parse(command));
    if (started !== generation) throw Error("expired_session");
    check();
    return result;
  });
  const handle: AgentPreviewHandler = async ({ action, runtimeId, conversationId, agentId }) => {
    if (!authorized() || !runtimeId || action.kind !== "browser")
      return { kind: "error", code: "not_authorized" };
    const started = generation;
    if (!(await available()) || !authorized() || started !== generation)
      return { kind: "error", code: "unavailable" };
    const receiptScope = JSON.stringify([viewer(), agentId, conversationId]);
    const result = await runtime.run(
      { runtimeId, conversationId, receiptScope, agentId },
      action.command,
    );
    return authorized() && started === generation
      ? { kind: "browser", result }
      : { kind: "error", code: "not_authorized" };
  };
  setInterval(() => runtime.expire(), 60000).unref();
  return {
    handle,
    reset: () => {
      generation++;
      attempts.clear();
      sidebar.close();
      for (const login of signIns.values()) login.destroy();
      profiles = undefined;
      return runtime.reset();
    },
  };
}
