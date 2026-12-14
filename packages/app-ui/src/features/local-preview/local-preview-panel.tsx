import { StudioAddressBar } from "./studio-tools";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PaneShell } from "@/components/layout/pane-shell";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import { VerticalSplitter } from "@/components/layout/vertical-splitter";
import {
  FileIcon,
  FolderOpenIcon,
  GlobeIcon,
  RefreshIcon,
  SelectTextIcon,
  TerminalIcon,
} from "@/icons";
import { useResizableWidth } from "@/hooks/use-resizable-width";
import { t } from "@/lib/i18n";
import { modalScope } from "@/lib/modal-scope";
import {
  localPreviewOverlays,
  useLocalPreview,
  type LocalPreview,
  type WorkbenchTab,
} from "./local-preview-context";
import { LocalPreviewInspector, type InspectorChatTarget } from "./local-preview-inspector";
import { previewFilename, previewSourceLocation } from "./preview-file-content";
import { PreviewFileError, WorkbenchFiles, workbenchIconButton } from "./workbench-files";

export const workbenchViews = [
  { id: "files", label: "messages.workbenchFiles", icon: FileIcon },
  { id: "terminal", label: "messages.workbenchTerminal", icon: TerminalIcon },
  { id: "web", label: "messages.studioBrowser", icon: GlobeIcon },
] as const;

/** Pages without a conversation splitter use the same app frame and divider. */
export function LocalPreviewDock() {
  const layout = useResizableWidth({
    storageKey: "ateam.layout.local-preview-width",
    defaultWidth: 520,
    min: 320,
    max: 760,
    edge: "start",
  });
  return (
    <>
      <VerticalSplitter
        active={layout.isDragging}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          layout.startResize(event);
        }}
      />
      <div
        className="flex h-full min-w-0 shrink-0"
        style={{ width: `min(${layout.width}px, 55%)` }}
      >
        <LocalPreviewPanel chatTarget={null} />
      </div>
    </>
  );
}

export function LocalPreviewPanel({
  chatTarget,
  embedded = false,
  visible = true,
}: {
  chatTarget: InspectorChatTarget | null;
  embedded?: boolean;
  visible?: boolean;
}) {
  const preview = useLocalPreview();
  const baseId = useId();
  const tabs = useRef<Partial<Record<WorkbenchTab, HTMLButtonElement | null>>>({});
  const [focusedTab, setFocusedTab] = useState<WorkbenchTab | null>(null);
  const tab = preview?.tab;

  if (!preview || (!embedded && !tab)) return null;
  const available = workbenchViews.filter(({ id }) => id !== "terminal" || preview.workbench);
  const tabPanelProps = (id: WorkbenchTab) => ({
    role: embedded ? undefined : "tabpanel",
    id: embedded ? undefined : baseId + "-" + id,
    "aria-labelledby": embedded ? undefined : baseId + "-" + id + "-tab",
    className: visible && tab === id ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden",
  });
  const panels = (
    <>
      <section {...tabPanelProps("web")}>
        <WorkbenchWeb
          preview={preview}
          visible={visible && tab === "web"}
          chatTarget={chatTarget}
        />
      </section>
      <section {...tabPanelProps("files")}>
        <WorkbenchFiles preview={preview} />
      </section>
      {preview.workbench && (
        <section {...tabPanelProps("terminal")}>
          {preview.folder ? (
            <div
              ref={visible && tab === "terminal" ? preview.mountTerminal : undefined}
              className="flex min-h-0 flex-1 flex-col"
            />
          ) : (
            <div className="m-auto grid justify-items-center gap-2 px-4 text-center">
              <Button size="sm" variant="outline" onClick={() => void preview.chooseFolder()}>
                <FolderOpenIcon className="size-4" /> {t("messages.workbenchChooseTerminalFolder")}
              </Button>
              <p className="text-xs text-text-muted">{t("messages.workbenchTerminalFolderHint")}</p>
            </div>
          )}
        </section>
      )}
    </>
  );
  if (embedded) {
    return (
      <div className={visible ? "flex h-full min-h-0 min-w-0 flex-1 flex-col" : "hidden"}>
        {panels}
      </div>
    );
  }
  return (
    <PaneShell role="side" className="relative" style={visible ? undefined : { display: "none" }}>
      <SidePanelHeader onClose={() => preview.close()}>
        <SidePanelHeaderTitle
          icon={<FolderOpenIcon className="size-4 shrink-0 text-text-secondary" />}
          title={t("messages.workbenchTitle")}
        />
      </SidePanelHeader>
      <div
        role="tablist"
        aria-label={t("messages.workbenchTitle")}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(null);
        }}
        className="scrollbar-hide flex h-9 min-w-0 shrink-0 items-stretch gap-2 overflow-x-auto overflow-y-hidden border-b border-border-subtle px-2"
      >
        {available.map(({ id, label, icon: Icon }, index) => (
          <button
            key={id}
            ref={(node) => {
              tabs.current[id] = node;
            }}
            type="button"
            role="tab"
            id={baseId + "-" + id + "-tab"}
            aria-controls={baseId + "-" + id}
            aria-selected={tab === id}
            tabIndex={(focusedTab ?? tab) === id ? 0 : -1}
            onFocus={() => setFocusedTab(id)}
            style={{ outlineOffset: -2 }}
            className="relative flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-2 text-xs font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary focus-outline aria-selected:border-text-primary aria-selected:text-text-primary"
            onClick={() => preview.showTab(id)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % available.length
                  : event.key === "ArrowLeft"
                    ? (index + available.length - 1) % available.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? available.length - 1
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              // Browsing the tablist with the keyboard should not launch a shell.
              tabs.current[available[next]!.id]?.focus();
            }}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{t(label)}</span>
          </button>
        ))}
      </div>
      {panels}
    </PaneShell>
  );
}

function WorkbenchWeb({
  preview,
  visible,
  chatTarget,
}: {
  preview: LocalPreview;
  visible: boolean;
  chatTarget: InspectorChatTarget | null;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const inspectorButton = useRef<HTMLButtonElement>(null);
  const [inspectorId, setInspectorId] = useState<number | null>(null);
  const { request, result, capability } = preview;
  const id = request?.id;
  const state = result?.state ?? "loading";
  const ready = result?.state === "ready";
  const inspecting = inspectorId === id && ready && visible;
  const dismissInspector = useCallback(() => {
    setInspectorId(null);
    inspectorButton.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!visible) setInspectorId(null);
  }, [visible]);

  const conversationId = chatTarget?.id;
  useLayoutEffect(
    () => () => {
      if (id !== undefined && conversationId) capability.revokeAgentShare(id);
    },
    [capability, id, conversationId],
  );

  useLayoutEffect(() => {
    const node = viewport.current;
    if (id === undefined || !node || !ready || !visible) return;
    let last = "";
    const sync = () => {
      const rect = node.getBoundingClientRect();
      const x = Math.ceil(rect.left);
      const y = Math.ceil(rect.top);
      const width = Math.floor(rect.right) - x;
      const height = Math.floor(rect.bottom) - y;
      const bounds =
        !modalScope.blocked && !localPreviewOverlays.blocked && width > 0 && height > 0
          ? { x, y, width, height }
          : null;
      const signature = JSON.stringify(bounds);
      if (signature === last) return;
      last = signature;
      capability.setBounds(id, bounds);
    };
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    const stopModal = modalScope.subscribe(sync);
    const stopOverlay = localPreviewOverlays.subscribe(sync);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    sync();
    return () => {
      observer.disconnect();
      stopModal();
      stopOverlay();
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      capability.setBounds(id, null);
    };
  }, [capability, id, ready, visible]);

  if (!request)
    return (
      <>
        <StudioAddressBar key="new" initial="" preview={preview} />
        <p className="m-auto px-4 text-center text-sm text-text-muted">
          {t("messages.studioLocalOnly")}
        </p>
      </>
    );
  const source = request.source;
  const url = source.kind === "url" ? new URL(source.url) : null;
  const label = source.kind === "url" ? url?.host : previewFilename(source);
  const location =
    source.kind === "url" ? (url?.href ?? source.url) : previewSourceLocation(source);
  const elementLocation =
    source.kind === "folder"
      ? source.relativePath
      : source.kind === "url"
        ? (url?.pathname ?? "/")
        : previewFilename(source);
  const reload = () => {
    setInspectorId(null);
    preview.reload();
  };
  const reloadLabel = t(
    source.kind === "url" ? "messages.reloadLocalPreview" : "messages.reloadPreviewFile",
  );
  return (
    <>
      <StudioAddressBar key={request.id} initial={url?.href ?? ""} preview={preview} />
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border-subtle px-3">
        <span className="min-w-0 flex-1 truncate text-xs text-text-secondary" title={location}>
          {label}
        </span>
        {ready && (
          <button
            ref={inspectorButton}
            type="button"
            aria-label={t("messages.previewInspector")}
            title={t(inspecting ? "messages.pickingPreviewElement" : "messages.previewInspector")}
            aria-pressed={inspecting}
            onClick={() => setInspectorId(inspecting ? null : request.id)}
            className={
              workbenchIconButton + " aria-pressed:bg-accent-soft aria-pressed:text-accent"
            }
          >
            <SelectTextIcon className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label={reloadLabel}
          title={reloadLabel}
          className={workbenchIconButton}
          disabled={state === "loading"}
          onClick={reload}
        >
          <RefreshIcon className="size-3.5" />
        </button>
      </div>
      <div
        data-local-preview-viewport
        ref={viewport}
        className="relative mx-px mb-px flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {state === "loading" && (
          <p role="status" className="m-auto text-xs text-text-muted">
            {t("messages.loading")}
          </p>
        )}
        {state === "failed" &&
          (source.kind === "url" ? (
            <div
              role="alert"
              className="m-auto max-w-xs space-y-3 px-4 text-center text-sm text-text-muted"
            >
              <p>{t("messages.openLocalPreviewFailed")}</p>
              <Button size="sm" variant="outline" onClick={reload}>
                {t("common.retry")}
              </Button>
            </div>
          ) : (
            <PreviewFileError reason={result?.reason} />
          ))}
        {inspecting && (
          <LocalPreviewInspector
            key={request.id}
            capability={capability}
            requestId={request.id}
            location={elementLocation}
            documentKey={location}
            webOrigin={url?.origin}
            chatTarget={chatTarget}
            onDismiss={dismissInspector}
          />
        )}
      </div>
    </>
  );
}
