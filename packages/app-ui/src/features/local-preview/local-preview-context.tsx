import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  LocalPreviewCapability,
  LocalWorkbenchCapability,
  LocalWorkbenchFolder,
} from "@ateam/client";
import { classifyPreviewFile } from "@ateam/shared";
import { t } from "@/lib/i18n";
import { ModalScope } from "@/lib/modal-scope";
import { toast } from "@/lib/toast";
import { getPlatform } from "@/platform";
import { previewFilename, readPreviewSource, type PreviewFileSource } from "./preview-file-content";

export type WorkbenchTab = "web" | "files" | "terminal";
type BrowserSource = { kind: "url"; url: string } | PreviewFileSource;
type BrowserRequest = { id: number; source: BrowserSource };
type BrowserResult = {
  id: number;
  state: "loading" | "ready" | "failed";
  reason?: "size" | "format";
};

export interface LocalPreview {
  capability: LocalPreviewCapability;
  workbench: LocalWorkbenchCapability | undefined;
  tab: WorkbenchTab | null;
  /** Changes for every explicit tool activation, even when its kind is the same. */
  activation?: number;
  showTab(tab: WorkbenchTab, trigger?: HTMLButtonElement): void;
  closeTab(tab: WorkbenchTab): void;
  request: BrowserRequest | null;
  result: BrowserResult | null;
  file: PreviewFileSource | null;
  folder: LocalWorkbenchFolder | null;
  mountTerminal(slot: HTMLDivElement | null): void;
  open(url: string, trigger: HTMLButtonElement): void;
  pickFile(trigger: HTMLButtonElement, suggestedPath?: string): Promise<void>;
  openAttachment(
    attachment: Extract<PreviewFileSource, { kind: "attachment" }>["attachment"],
    trigger: HTMLButtonElement,
  ): void;
  chooseFolder(): Promise<void>;
  selectFolderFile(relativePath: string, filename: string): void;
  previewHtml(source: PreviewFileSource): void;
  reload(): void;
  close(restoreFocus?: boolean): void;
}

const LocalPreviewContext = createContext<LocalPreview | null>(null);
export const localPreviewOverlays = new ModalScope();
const WorkbenchTerminal = lazy(() => import("./workbench-terminal"));

export function LocalPreviewProvider({ children }: { children: ReactNode }) {
  const { localPreview: capability, localWorkbench: workbench } = getPlatform();
  const [{ tab, activation }, setSelection] = useState<{
    tab: WorkbenchTab | null;
    activation: number;
  }>({ tab: null, activation: 0 });
  const [request, setRequest] = useState<BrowserRequest | null>(null);
  const [result, setResult] = useState<BrowserResult | null>(null);
  const [file, setFile] = useState<PreviewFileSource | null>(null);
  const [folder, setFolder] = useState<LocalWorkbenchFolder | null>(null);
  const [usedTerminal, setUsedTerminal] = useState(false);
  const [terminalMounted, setTerminalMounted] = useState(false);
  const [terminalHost] = useState(() => {
    if (!workbench || typeof document === "undefined") return null;
    const host = document.createElement("div");
    host.className = "flex min-h-0 flex-1 flex-col";
    return host;
  });
  const terminalParking = useRef<HTMLDivElement>(null);
  const folderRef = useRef<LocalWorkbenchFolder | null>(null);
  const fileToken = useRef<string | null>(null);
  const browserToken = useRef<string | null>(null);
  const openedId = useRef<number | null>(null);
  const desiredId = useRef<number | null>(null);
  const nextId = useRef(0);
  const attempt = useRef(0);
  const intent = useRef(0);
  const closedFileDestinations = useRef({ files: 0, web: 0 });
  const choosing = useRef(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const currentResult = result?.id === request?.id ? result : null;

  const release = useCallback(
    (token: { current: string | null }) => {
      const other = token === browserToken ? fileToken : browserToken;
      if (token.current && token.current !== other.current) capability?.releaseFile(token.current);
      token.current = null;
    },
    [capability],
  );

  const closeView = useCallback(() => {
    if (openedId.current !== null) capability?.close(openedId.current);
    openedId.current = null;
  }, [capability]);

  const dispose = useCallback(() => {
    intent.current += 1;
    attempt.current += 1;
    desiredId.current = null;
    closeView();
    release(browserToken);
    release(fileToken);
    if (folderRef.current) workbench?.releaseFolder(folderRef.current.id);
    folderRef.current = null;
  }, [closeView, release, workbench]);

  useEffect(() => dispose, [dispose]);

  const close = useCallback(
    (restoreFocus = true) => {
      intent.current += 1;
      attempt.current += 1;
      desiredId.current = null;
      closeView();
      release(browserToken);
      release(fileToken);
      setSelection((selection) =>
        selection.tab === null ? selection : { ...selection, tab: null },
      );
      setRequest(null);
      setResult(null);
      setFile((source) => (source?.kind === "folder" ? source : null));
      const button = trigger.current;
      trigger.current = null;
      if (restoreFocus)
        requestAnimationFrame(() => {
          if (button?.isConnected && button.getClientRects().length) button.focus();
        });
    },
    [closeView, release],
  );

  const closeTab = (closing: WorkbenchTab) => {
    if (closing === "web") {
      closedFileDestinations.current.web += 1;
      attempt.current += 1;
      desiredId.current = null;
      closeView();
      release(browserToken);
      setRequest(null);
      setResult(null);
    } else if (closing === "files") {
      closedFileDestinations.current.files += 1;
      release(fileToken);
      setFile(null);
    } else {
      setUsedTerminal(false);
    }
    setSelection((selection) =>
      selection.tab === closing ? { ...selection, tab: null } : selection,
    );
  };

  const mountTerminal = useCallback(
    (slot: HTMLDivElement | null) => {
      // Keep the emulator and its PTY connection alive when another side pane
      // takes the slot. A stable portal also preserves scrollback on return.
      if (!terminalHost) return;
      (slot ?? terminalParking.current)?.append(terminalHost);
      setTerminalMounted(slot !== null);
    },
    [terminalHost],
  );

  const showTab = (next: WorkbenchTab, button?: HTMLButtonElement) => {
    if (button) trigger.current = button;
    if (next === "terminal") setUsedTerminal(true);
    setSelection((selection) => ({ tab: next, activation: selection.activation + 1 }));
  };

  const openBrowser = (source: BrowserSource, button?: HTMLButtonElement) => {
    intent.current += 1;
    if (source.kind !== "file" || browserToken.current !== source.file.token) release(browserToken);
    if (source.kind === "file") browserToken.current = source.file.token;
    const id = ++nextId.current;
    desiredId.current = id;
    showTab("web", button);
    setRequest({ id, source });
  };

  const openFile = (source: PreviewFileSource, button?: HTMLButtonElement) => {
    intent.current += 1;
    if (source.kind !== "file" || fileToken.current !== source.file.token) release(fileToken);
    if (source.kind === "file") fileToken.current = source.file.token;
    setFile(source);
    showTab("files", button);
  };

  const load = useCallback(
    async (wanted: BrowserRequest, reload = false) => {
      if (!capability || desiredId.current !== wanted.id) return;
      const { id, source } = wanted;
      const generation = ++attempt.current;
      const current = () => attempt.current === generation && desiredId.current === id;
      setResult({ id, state: "loading" });
      try {
        if (source.kind === "url") {
          openedId.current = id;
          if (reload) await capability.reload(id);
          else await capability.open({ id, url: source.url });
        } else {
          const read = await readPreviewSource(capability, workbench, source);
          if (!current()) return;
          if (read.state === "failed" || read.content.kind !== "html") {
            closeView();
            setResult({
              id,
              state: "failed",
              reason: read.state === "failed" ? read.reason : "format",
            });
            return;
          }
          openedId.current = id;
          await capability.open({ id, html: read.content.text });
        }
        if (current()) setResult({ id, state: "ready" });
      } catch {
        if (current()) setResult({ id, state: "failed" });
      }
    },
    [capability, closeView, workbench],
  );

  useEffect(() => {
    if (!capability || !request) return;
    const stop = capability.onFailure((id) => {
      if (id !== request.id || desiredId.current !== id) return;
      attempt.current += 1;
      setResult({ id, state: "failed" });
    });
    void load(request);
    return stop;
  }, [capability, request, load]);

  const pick = async <T,>(
    select: () => Promise<T | null>,
    accept: (item: T) => void,
    discard: (item: T) => void,
  ) => {
    if (choosing.current) return;
    choosing.current = true;
    const started = ++intent.current;
    const stopOverlay = localPreviewOverlays.acquire();
    try {
      const item = await select();
      if (!item) return;
      if (started === intent.current) accept(item);
      else discard(item);
    } catch {
      if (started === intent.current) toast.error(t("messages.openPreviewFileFailed"));
    } finally {
      stopOverlay();
      choosing.current = false;
    }
  };

  const value: LocalPreview | null = capability
    ? {
        capability,
        workbench,
        tab,
        activation,
        showTab,
        closeTab,
        request,
        result: currentResult,
        file,
        folder,
        close,
        mountTerminal,
        open: (url, button) => openBrowser({ kind: "url", url }, button),
        openAttachment(attachment, button) {
          const source = { kind: "attachment", attachment } as const;
          if (classifyPreviewFile(attachment.filename, attachment.content_type)?.kind === "html")
            openBrowser(source, button);
          else openFile(source, button);
        },
        pickFile(button, suggestedPath) {
          // A native file picker chooses its destination only after the user
          // picks a file. Closing one tab must not cancel a pick for its sibling.
          const beforePick = { ...closedFileDestinations.current };
          return pick(
            () => capability.pickFile(suggestedPath),
            (picked) => {
              const destination =
                classifyPreviewFile(picked.filename)?.kind === "html" ? "web" : "files";
              if (
                !button.isConnected ||
                beforePick[destination] !== closedFileDestinations.current[destination]
              ) {
                capability.releaseFile(picked.token);
                return;
              }
              const source = { kind: "file", file: picked } as const;
              if (destination === "web") openBrowser(source, button);
              else openFile(source, button);
            },
            (picked) => capability.releaseFile(picked.token),
          );
        },
        async chooseFolder() {
          if (!workbench) return;
          await pick(
            () => workbench.chooseFolder(),
            (chosen) => {
              if (folderRef.current?.id === chosen.id) return;
              folderRef.current = chosen;
              setFolder(chosen);
              if (file?.kind === "folder") setFile(null);
              if (request?.source.kind === "folder") {
                desiredId.current = null;
                closeView();
                setRequest(null);
                setResult(null);
              }
            },
            (chosen) => {
              if (folderRef.current?.id !== chosen.id) workbench.releaseFolder(chosen.id);
            },
          );
        },
        selectFolderFile(relativePath, filename) {
          const root = folderRef.current;
          if (!root) return;
          openFile({
            kind: "folder",
            folderId: root.id,
            relativePath,
            filename,
            path: root.path.replace(/[\\/]$/, "") + "/" + relativePath,
          });
        },
        previewHtml(source) {
          if (source.kind === "folder" && folderRef.current?.id !== source.folderId) return;
          if (classifyPreviewFile(previewFilename(source))?.kind === "html") openBrowser(source);
        },
        reload() {
          if (request) void load(request, currentResult?.state === "ready");
        },
      }
    : null;

  return (
    <LocalPreviewContext.Provider value={value}>
      {children}
      <div ref={terminalParking} hidden />
      {terminalHost &&
        usedTerminal &&
        workbench &&
        folder &&
        createPortal(
          <Suspense
            fallback={
              <div role="status" className="m-auto text-xs text-text-muted">
                {t("messages.loading")}
              </div>
            }
          >
            <WorkbenchTerminal
              key={folder.id}
              capability={workbench}
              folder={folder}
              visible={tab === "terminal" && terminalMounted}
            />
          </Suspense>,
          terminalHost,
        )}
    </LocalPreviewContext.Provider>
  );
}

export function useLocalPreview(): LocalPreview | null {
  return useContext(LocalPreviewContext);
}

export function useLocalPreviewOverlay(open: boolean): void {
  useLayoutEffect(() => (open ? localPreviewOverlays.acquire() : undefined), [open]);
}
