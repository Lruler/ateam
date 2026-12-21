import { useAgents } from "@/features/agents/hooks/hooks";
import type { BrowserTask } from "@ateam/shared";
import { BrowserTaskPanel } from "./browser-task-panel";
import { BrowserSidebar } from "./browser-sidebar";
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
import { WorkspaceTarget } from "./workspace-target";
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
      <VerticalSplitter active={layout.isDragging} onPointerDown={layout.startResize} />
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
  browserTasks,
  embedded = false,
  visible = true,
}: {
  chatTarget: InspectorChatTarget | null;
  browserTasks?: BrowserTask[];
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
        <BrowserWorkspace
          tasks={browserTasks}
          preview={preview}
          visible={visible && tab === "web"}
          chatTarget={chatTarget}
        />
      </section>
      {tab && tab !== "web" && preview.workspace && (
        <div className="mx-3 mt-2 flex min-w-0 items-center gap-2 empty:hidden">
          <WorkspaceTarget preview={preview} />
        </div>
      )}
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

function BrowserWorkspace({
  tasks,
  ...props
}: {
  tasks?: BrowserTask[];
  preview: LocalPreview;
  visible: boolean;
  chatTarget: InspectorChatTarget | null;
}) {
  const [selected, setSelected] = useState<string>();
  const agents = useAgents({ enabled: !!tasks?.length });
  const requester = (task: BrowserTask) => {
    const agent = agents.data?.find((a) => a.id === task.requesterId);
    return agent?.display_name || agent?.name || t("messages.unknownAgent");
  };
  const local = props.preview.request?.id;
  const loan = tasks?.find((task) => task.backend === "embedded" && task.borrowed && task.work);
  const spaces = useRef<HTMLDivElement>(null);
  const previousLoan = useRef<string>();
  const current =
    selected === "local"
      ? undefined
      : (tasks?.find((task) => task.taskId === selected) ??
        tasks?.find((task) => task.owner === "user") ??
        tasks?.[0]);
  const currentId = current?.taskId;
  useLayoutEffect(() => {
    const returned = previousLoan.current && previousLoan.current === selected && !loan && tasks;
    previousLoan.current = loan?.taskId;
    if (returned) setSelected("local");
    else if (currentId) setSelected(currentId);
    if (props.visible)
      spaces.current
        ?.querySelector('[aria-pressed="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentId, loan?.taskId, props.visible, selected, !!tasks]);
  useLayoutEffect(() => {
    if (local !== undefined) setSelected("local");
  }, [local]);
  const show = !!current && props.visible;
  return (
    <>
      {tasks && tasks.length > 0 && (
        <div
          ref={spaces}
          className="browser-spaces"
          role="group"
          aria-label={t("agents.browserChooseTask")}
        >
          <button
            className="focus-outline"
            type="button"
            aria-pressed={!current}
            onClick={() => setSelected(loan && !local ? loan.taskId : "local")}
          >
            <GlobeIcon aria-hidden className="size-3.5" />
            {t(local !== undefined ? "agents.browserLocal" : "agents.browserPersonal")}
          </button>
          {tasks.map((task, index) => {
            const site = (task.origin || task.sidebar?.origin || "").replace(/^https?:\/\//, "");
            const name = requester(task);
            const title = [name, site, task.owner === "user" ? t("agents.browserNeedsYou") : ""]
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                type="button"
                className="focus-outline"
                key={task.taskId}
                aria-pressed={task.taskId === currentId}
                title={title}
                aria-label={title}
                data-human={task.owner === "user"}
                onClick={() => setSelected(task.taskId)}
              >
                <span aria-hidden className="browser-space-dot" />
                <span className="truncate">
                  {tasks.length > 1 ? index + 1 + " · " : ""}
                  {name}
                </span>
                {task.owner === "user" && currentId !== task.taskId && (
                  <small>{t("agents.browserNeedsYou")}</small>
                )}
              </button>
            );
          })}
        </div>
      )}
      {show && (
        <BrowserTaskPanel key={current.taskId} task={current} requester={requester(current)} />
      )}
      <div className={current ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        <WorkbenchWeb {...props} visible={props.visible && !current} />
      </div>
    </>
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

  const sidebar = <BrowserSidebar visible={visible} preview={preview} />;
  if (!request) return <>{sidebar}</>;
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
      {sidebar}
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
