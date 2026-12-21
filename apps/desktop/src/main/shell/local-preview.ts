import {
  BrowserWindow,
  WebContentsView,
  session,
  type Certificate,
  type Rectangle,
  type Session,
} from "electron";
import { randomUUID } from "node:crypto";
import {
  AGENT_PREVIEW_IMAGE_LIMIT,
  isLoopbackHost,
  parseLocalPreviewUrl,
  PREVIEW_FILE_BYTE_LIMIT,
  type AgentPreviewHandler,
} from "@ateam/shared";
import type { LocalPreviewBounds, LocalPreviewRequest } from "@ateam/client";
import type { GuardedIpcRegistrar } from "../ipc/guarded-ipc.js";
import {
  pickPreviewFile,
  PREVIEW_FILE_SCHEME,
  readPreviewFile,
  registerPreviewFileScheme,
  servePreviewDocument,
} from "./preview-file.js";
import { inspectPreview, parseInspectorAction } from "./preview-inspector.js";
import { capturePreviewJpeg, runPreviewPageAction } from "./agent-preview.js";

const LOAD_TIMEOUT_MS = 15_000;
const AGENT_ACTION_TIMEOUT_MS = 8_000;

async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("Preview action timed out")),
        Math.max(0, deadline - Date.now()),
      );
    });
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function effectivePort(url: URL): string {
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

function matchesOrigin(url: URL, target: URL): boolean {
  return (
    url.protocol === target.protocol && url.host === target.host && !url.username && !url.password
  );
}

function webSocketOrigin(target: URL): string {
  return target.origin.replace(/^http/, "ws");
}

function allowsRequest(address: string, resourceType: string, target: URL): boolean {
  try {
    const url = new URL(address);
    if (matchesOrigin(url, target)) return true;
    if (
      resourceType === "webSocket" &&
      (target.protocol === "http:" || target.protocol === "https:")
    ) {
      return url.origin === webSocketOrigin(target) && !url.username && !url.password;
    }
    if (resourceType === "mainFrame" || resourceType === "subFrame") return false;
    return (
      url.protocol === "data:" ||
      (url.protocol === "blob:" && matchesOrigin(new URL(url.pathname), target))
    );
  } catch {
    return false;
  }
}

interface PreviewSession {
  session: Session;
  target: URL | null;
  html: string | null;
}

interface ActivePreview {
  id: number;
  requested: URL;
  owner: BrowserWindow;
  view: WebContentsView;
  slot: PreviewSession;
  detachOwner: () => void;
  ready: boolean;
  bounds: Rectangle | null;
  loadToken?: symbol;
  pickToken?: symbol;
  selected?: string;
  document: symbol;
  snapshotDocument?: symbol;
  agentBusy?: boolean;
  agentGrant?: { reference: string; conversationId: string; viewerIsCurrent: () => boolean };
}

function createPreviewSession(isAppPort: (target: URL) => boolean): PreviewSession {
  const isolated = session.fromPartition(`local-preview-${randomUUID()}`, { cache: false });
  const slot: PreviewSession = { session: isolated, target: null, html: null };
  servePreviewDocument(isolated, () => ({ url: slot.target, html: slot.html }));
  // An in-memory partition starts without Ateam's session cookie or Chrome's
  // profile. While a partition is idle or being cleared, all requests fail.
  isolated.webRequest.onBeforeRequest((details, callback) => {
    const target = slot.target;
    callback({
      cancel:
        !target || isAppPort(target) || !allowsRequest(details.url, details.resourceType, target),
    });
  });
  // Chromium applies this policy to documents and workers, including network
  // APIs outside the ordinary HTTP request hook. WebRTC stays disabled.
  isolated.webRequest.onHeadersReceived(
    { urls: ["http://*/*", "https://*/*"] },
    ({ responseHeaders }, callback) => {
      const target = slot.target;
      if (!target) {
        callback({ cancel: true });
        return;
      }
      const headers = { ...responseHeaders };
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === "connection-allowlist") delete headers[name];
      }
      headers["Connection-Allowlist"] = [
        `(response-origin "${webSocketOrigin(target)}/*"); redirects=allow`,
      ];
      callback({ responseHeaders: headers });
    },
  );
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.setDevicePermissionHandler(() => false);
  isolated.on("will-download", (event) => event.preventDefault());
  return slot;
}

async function clearPreviewSession(slot: PreviewSession): Promise<void> {
  slot.target = null;
  slot.html = null;
  await slot.session.closeAllConnections();
  await slot.session.clearData();
  await slot.session.clearAuthCache();
}

export function registerLocalPreviewIpc(
  ipc: GuardedIpcRegistrar,
  appUrls: () => Array<string | null>,
  captureViewer: () => (() => boolean) | null,
): AgentPreviewHandler {
  registerPreviewFileScheme();
  let active: ActivePreview | null = null;
  const pickedFiles = new Map<
    string,
    { path: string; owner: Electron.WebContents; revoke: () => void }
  >();
  // Electron retains partitions until app exit. Recycle them after cleanup so
  // reopening a preview does not leave a new browser context behind each time.
  const idleSessions: PreviewSession[] = [];
  const isAppPort = (target: URL) =>
    target.protocol !== `${PREVIEW_FILE_SCHEME}:` &&
    appUrls().some((address) => {
      if (!address) return false;
      const url = new URL(address);
      return isLoopbackHost(url.hostname) && effectivePort(url) === effectivePort(target);
    });

  function closePreview(preview: ActivePreview): void {
    if (active !== preview) return;
    active = null;
    preview.detachOwner();
    const { owner, view, slot } = preview;
    slot.target = null;
    slot.html = null;
    if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
    const contents = view.webContents;
    const release = () => {
      void clearPreviewSession(slot)
        .then(() => idleSessions.push(slot))
        .catch(() => {});
    };
    if (contents.isDestroyed()) release();
    else {
      contents.once("destroyed", release);
      contents.close({ waitForBeforeUnload: false });
    }
  }

  function cancelPick(preview: ActivePreview): void {
    if (!preview.pickToken || preview.view.webContents.isDestroyed()) return;
    preview.pickToken = undefined;
    if (!preview.view.webContents.isLoadingMainFrame()) {
      void inspectPreview(preview.view.webContents, { kind: "cancel" }).catch(() => {});
    }
  }

  async function load(preview: ActivePreview, address: string): Promise<void> {
    const token = Symbol();
    cancelPick(preview);
    preview.loadToken = token;
    const { view, slot } = preview;
    const current = () => active === preview && preview.loadToken === token;
    preview.ready = false;
    view.setVisible(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Local preview timed out")), LOAD_TIMEOUT_MS);
      });
      const navigate = async () => {
        await slot.session.setProxy({ mode: "direct" });
        if (current()) await view.webContents.loadURL(address);
      };
      await Promise.race([navigate(), deadline]);
      if (current()) {
        preview.ready = true;
        if (preview.bounds) view.setVisible(true);
      }
    } catch (error) {
      if (current() && !view.webContents.isDestroyed()) view.webContents.stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  ipc.handle("preview:openLocal", async (event, request: LocalPreviewRequest | null) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!request || typeof request !== "object" || !owner || !Number.isSafeInteger(request.id)) {
      throw new Error("Invalid local preview request");
    }
    const id = request.id;
    const html =
      "html" in request &&
      typeof request.html === "string" &&
      Buffer.byteLength(request.html, "utf8") <= PREVIEW_FILE_BYTE_LIMIT
        ? request.html
        : null;
    const target =
      html !== null
        ? active?.owner === owner && active.id === id && active.slot.html !== null
          ? active.requested
          : new URL(`${PREVIEW_FILE_SCHEME}://${randomUUID()}/index.html`)
        : parseLocalPreviewUrl("url" in request ? request.url : null);
    if (!target || isAppPort(target)) {
      if (active && active.owner === owner) closePreview(active);
      throw new Error("Invalid local preview address");
    }
    let preview = active;
    if (preview?.owner !== owner || !matchesOrigin(preview.requested, target)) {
      if (preview) closePreview(preview);
      const slot = idleSessions.pop() ?? createPreviewSession(isAppPort);
      slot.target = target;
      const view = new WebContentsView({
        webPreferences: {
          session: slot.session,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
          disableDialogs: true,
        },
      });
      const contents = view.webContents;
      const sender = event.sender;
      view.setVisible(false);
      view.setBorderRadius(8);
      owner.contentView.addChildView(view);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      contents.on("will-frame-navigate", (details) => {
        if (!details.isMainFrame && details.url === "about:blank") return;
        if (!matchesOrigin(new URL(details.url), target)) details.preventDefault();
      });
      contents.on("will-redirect", (details) => {
        if (!matchesOrigin(new URL(details.url), target)) details.preventDefault();
      });
      contents.on("will-prevent-unload", (event) => event.preventDefault());
      contents.on("select-client-certificate", (event, _url, _list, reply) => {
        event.preventDefault();
        // Electron accepts an omitted certificate to decline the request.
        (reply as (certificate?: Certificate) => void)();
      });
      const close = () => closePreview(created);
      const onOwnerNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (details.isMainFrame && !details.isSameDocument) close();
      };
      const created: ActivePreview = {
        id,
        requested: target,
        owner,
        view,
        slot,
        ready: false,
        bounds: null,
        document: Symbol(),
        detachOwner: () => {
          sender.off("destroyed", close);
          sender.off("did-start-navigation", onOwnerNavigation);
        },
      };
      sender.once("destroyed", close);
      sender.on("did-start-navigation", onOwnerNavigation);
      const notifyFailure = () => {
        if (active === created && !sender.isDestroyed()) {
          created.ready = false;
          view.setVisible(false);
          sender.send("preview:failed", created.id);
        }
      };
      contents.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
        // A direct open/reload reports its own error through the invoke.
        if (created.ready && mainFrame && code !== -3) notifyFailure();
      });
      contents.on("render-process-gone", () => {
        notifyFailure();
        close();
      });
      contents.on("did-start-navigation", (details) => {
        if (details.isMainFrame && active === created && !sender.isDestroyed()) {
          created.selected = undefined;
          created.document = Symbol();
          if (details.isSameDocument) cancelPick(created);
          else created.pickToken = undefined;
          sender.send("preview:navigated", created.id);
        }
      });
      contents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
        if (isMainFrame) created.snapshotDocument = undefined;
      });

      active = created;
      preview = created;
    }

    if (preview.id !== id) {
      cancelPick(preview);
      preview.selected = undefined;
      preview.agentGrant = undefined;
      preview.snapshotDocument = undefined;
      preview.bounds = null;
      preview.view.setVisible(false);
    }
    preview.slot.html = html;
    preview.id = id;
    preview.requested = target;
    if (html !== null || !preview.ready || preview.view.webContents.getURL() !== target.href) {
      await load(preview, target.href);
    }
  });

  ipc.on("preview:bounds", (_event, id: unknown, bounds: LocalPreviewBounds | null) => {
    const preview = active;
    if (!preview || preview.id !== id || preview.owner.isDestroyed()) return;
    const fitted = fitBounds(bounds, preview.owner.getContentSize());
    preview.bounds = fitted;
    if (fitted) preview.view.setBounds(fitted);
    if (preview.ready && fitted) {
      preview.view.setVisible(true);
    } else {
      cancelPick(preview);
      preview.view.setVisible(false);
    }
  });

  function reload(preview: ActivePreview) {
    const current = parseLocalPreviewUrl(preview.view.webContents.getURL());
    const url = current && matchesOrigin(current, preview.requested) ? current : preview.requested;
    return load(preview, url.href);
  }

  ipc.handle("preview:reload", async (_event, id: unknown) => {
    const preview = active;
    if (!preview || preview.id !== id) throw new Error("No active local preview");
    await reload(preview);
  });

  ipc.handle("preview:pickFile", async (event, suggestedPath: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) throw new Error("No preview window");
    if (active?.owner === owner) cancelPick(active);
    const selected = await pickPreviewFile(owner, suggestedPath);
    if (!selected || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame)
      return null;

    const sender = event.sender;
    const token = randomUUID();
    const revoke = () => {
      sender.off("destroyed", revoke);
      sender.off("did-start-navigation", navigate);
      pickedFiles.delete(token);
    };
    const navigate = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) revoke();
    };
    if (pickedFiles.size >= 8) pickedFiles.values().next().value?.revoke();
    pickedFiles.set(token, { path: selected.path, owner: sender, revoke });
    sender.once("destroyed", revoke);
    sender.on("did-start-navigation", navigate);
    return { filename: selected.filename, path: selected.path, token };
  });

  ipc.handle("preview:readFile", async ({ sender }, token: unknown) => {
    if (typeof token !== "string") throw new Error("Preview file is no longer selected");
    const selected = pickedFiles.get(token);
    if (!selected || selected.owner !== sender)
      throw new Error("Preview file is no longer selected");
    const bytes = await readPreviewFile(selected.path);
    if (pickedFiles.get(token) !== selected) throw new Error("Preview file is no longer selected");
    return bytes;
  });

  ipc.on("preview:releaseFile", ({ sender }, token: unknown) => {
    const selected = typeof token === "string" ? pickedFiles.get(token) : undefined;
    if (selected?.owner === sender) selected.revoke();
  });

  ipc.handle("preview:inspect", async (_event, id: unknown, rawAction: unknown) => {
    const action = parseInspectorAction(rawAction);
    const preview = active;
    if (!preview || preview.id !== id || !preview.ready) return null;
    const contents = preview.view.webContents;
    if (contents.isDestroyed() || contents.isLoadingMainFrame()) return null;
    if (action.kind === "cancel") {
      cancelPick(preview);
      return null;
    }
    if (action.kind !== "pick") return inspectPreview(contents, action);
    if (!preview.view.getVisible()) return null;
    const token = Symbol();
    preview.pickToken = token;
    preview.selected = undefined;
    contents.focus();
    const current = () => active === preview && preview.id === id && preview.pickToken === token;
    try {
      const element = await inspectPreview(contents, action);
      if (!element || !current()) return null;
      // The trusted renderer uses this still while its popover is above the
      // native view. Neither the form nor its draft enters the preview page.
      const frame = await capturePreviewJpeg(contents, 1600, 87)
        .then((image) => (image ? Uint8Array.from(image) : undefined))
        .catch(() => undefined);
      if (!current()) return null;
      preview.selected = element.selection;
      return { ...element, frame };
    } finally {
      if (preview.pickToken === token) preview.pickToken = undefined;
    }
  });

  ipc.on("preview:close", (_event, id: unknown) => {
    if (active && active.id === id) closePreview(active);
  });

  ipc.handle(
    "preview:shareAgent",
    (_event, id: unknown, selection: unknown, conversationId: unknown) => {
      const preview = active;
      if (
        !preview ||
        preview.id !== id ||
        !preview.ready ||
        !preview.selected ||
        preview.selected !== selection ||
        preview.slot.html !== null ||
        typeof conversationId !== "string" ||
        !conversationId ||
        conversationId.length > 160
      )
        return null;
      const viewerIsCurrent = captureViewer();
      if (!viewerIsCurrent) return null;
      if (
        preview.agentGrant?.conversationId !== conversationId ||
        !preview.agentGrant.viewerIsCurrent()
      ) {
        preview.agentGrant = { reference: randomUUID(), conversationId, viewerIsCurrent };
        preview.snapshotDocument = undefined;
      }
      return preview.agentGrant.reference;
    },
  );

  ipc.on("preview:revokeAgent", (_event, id: unknown) => {
    if (active && active.id === id) active.agentGrant = undefined;
  });

  return async ({ preview: reference, conversationId, action }) => {
    const preview = active;
    const grant = preview?.agentGrant;
    if (
      !preview ||
      !grant ||
      grant.reference !== reference ||
      grant.conversationId !== conversationId ||
      !grant.viewerIsCurrent()
    )
      return { kind: "error", code: "not_authorized" };
    const { view } = preview;
    const contents = view.webContents;
    if (contents.isDestroyed()) return { kind: "error", code: "unavailable" };
    if (!preview.ready || preview.agentBusy || preview.pickToken || contents.isLoadingMainFrame()) {
      return { kind: "error", code: "busy" };
    }
    if (!view.getVisible()) return { kind: "error", code: "not_visible" };
    const url = parseLocalPreviewUrl(contents.getURL());
    if (!url || !matchesOrigin(url, preview.requested))
      return { kind: "error", code: "not_authorized" };
    const document = preview.document;
    if (action.kind === "browser") return { kind: "error", code: "not_authorized" };
    if (action.kind === "click" && preview.snapshotDocument !== document) {
      return { kind: "error", code: "stale_target" };
    }
    const current = () =>
      active === preview && preview.agentGrant === grant && grant.viewerIsCurrent();
    const deadline = Date.now() + AGENT_ACTION_TIMEOUT_MS;
    preview.agentBusy = true;
    try {
      if (action.kind === "reload") {
        await reload(preview);
        return current() ? { kind: "reloaded" } : { kind: "error", code: "not_authorized" };
      }
      if (action.kind === "screenshot") {
        const image = await beforeDeadline(capturePreviewJpeg(contents, 1200, 78), deadline);
        if (!current() || preview.document !== document || !view.getVisible()) {
          return { kind: "error", code: "not_authorized" };
        }
        const jpeg = image?.toString("base64");
        return jpeg && jpeg.length <= AGENT_PREVIEW_IMAGE_LIMIT
          ? { kind: "screenshot", jpeg }
          : { kind: "error", code: "failed" };
      }
      const result = await beforeDeadline(
        runPreviewPageAction(contents, action, deadline),
        deadline,
      );
      if (
        !current() ||
        (action.kind === "snapshot" && (preview.document !== document || !view.getVisible()))
      ) {
        return { kind: "error", code: "not_authorized" };
      }
      if (result.kind === "snapshot") preview.snapshotDocument = document;
      return result;
    } catch {
      preview.snapshotDocument = undefined;
      if (action.kind === "reload" && current() && !preview.ready && !preview.owner.isDestroyed()) {
        preview.owner.webContents.send("preview:failed", preview.id);
      }
      return { kind: "error", code: "failed" };
    } finally {
      preview.agentBusy = false;
    }
  };
}

function fitBounds(bounds: LocalPreviewBounds | null, [maxWidth = 0, maxHeight = 0]: number[]) {
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)) {
    return null;
  }
  const x = Math.max(0, bounds.x);
  const y = Math.max(0, bounds.y);
  const width = Math.min(maxWidth, bounds.x + bounds.width) - x;
  const height = Math.min(maxHeight, bounds.y + bounds.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
