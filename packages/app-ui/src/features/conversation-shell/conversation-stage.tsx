import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useCompactLayout } from "@/navigation/layout";
import { PageLiveBoundary } from "@/navigation/page-stack";
import { SplitPane } from "@/components/layout/split-pane";
import { AppDropdownMenu, AppDropdownMenuItem } from "@/components/menus/app-context-menu";
import { ConversationViewSkeleton } from "@/features/conversation-shell/components/conversation-view-skeleton";
import { useBrowserTasks } from "@/features/local-preview/browser-task-panel";
import { LocalPreviewPanel, workbenchViews } from "@/features/local-preview/local-preview-panel";
import {
  useLocalPreview,
  useLocalPreviewOverlay,
} from "@/features/local-preview/local-preview-context";
import { CloseIcon, LayersIcon, PlusIcon, StarIcon, TaskIcon, ThreadIcon } from "@/icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useNav, useRouteState } from "@/router";
import { ChatTurnSidebar } from "@/features/agents/components/chat-turn-sidebar";
import { TurnWorkspace, type TurnSelection } from "./turn-workspace";
import { CollaborationWorkspaceContext } from "./conversation-workspace-context";
import type {
  ConversationContent,
  RoutedWorkspaceTab,
  WorkspaceSurface,
} from "./conversation-content";

type Props = {
  content: ConversationContent;
  ready: boolean;
  fullscreen: boolean;
  storageKey: string;
};

type WorkbenchId = (typeof workbenchViews)[number]["id"];
type TabId = RoutedWorkspaceTab["kind"] | WorkbenchId | "collaboration" | "summary";
const routeLabels = {
  thread: "conversationShell.workspaceThread",
  conversation: "conversationShell.workspaceSideChat",
  task: "conversationShell.workspaceChanges",
  agent: "conversationShell.workspaceAgent",
  human: "conversationShell.workspacePerson",
  settings: "conversationShell.workspaceSettings",
} as const;

export function ConversationStage({ ready, ...props }: Props) {
  if (!ready) return <ConversationViewSkeleton />;
  return <WorkspaceStage key={props.content.workspace?.scope} {...props} />;
}

function WorkspaceStage({ content, fullscreen, storageKey }: Omit<Props, "ready">) {
  const compact = useCompactLayout();
  const nav = useNav();
  const route = useRouteState();
  const preview = useLocalPreview();
  const workspace = content.workspace;
  const tools = workspace?.tools;
  const routeTab = content.secondaryTab;
  const currentRoute = routeTab?.kind ?? null;
  const routeTarget = routeTab?.target ?? null;
  const previewTab = tools ? preview?.tab : null;
  const previewActivation = tools ? preview?.activation : undefined;
  const [active, setActive] = useState<TabId | null>(previewTab ?? currentRoute);
  const [collapsed, setCollapsed] = useState(false);
  const browserTasks = useBrowserTasks(
    tools?.chatTarget?.id,
    preview,
    !currentRoute && !active && !collapsed,
  );
  const [collaboration, setCollaboration] = useState<string | null>(null);
  const room = workspace?.conversationId;
  const [summary, setSummary] = useState<{ room: string; selection: TurnSelection } | null>(null);
  const [highlights, setHighlights] = useState<readonly string[]>([]);
  const inspecting = !!room && summary?.room === room;
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [focusedTab, setFocusedTab] = useState<TabId | null>(null);
  const [routes, setRoutes] = useState<RoutedWorkspaceTab[]>(() => (routeTab ? [routeTab] : []));
  const [closedTools, setClosedTools] = useState<WorkbenchId[]>([]);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [pendingRoute, setPendingRoute] = useState<RoutedWorkspaceTab | null>(null);
  const nextRouteFromClose = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const primaryPane = useRef<HTMLDivElement>(null);
  const previousRoute = useRef<{ kind: RoutedWorkspaceTab["kind"]; target: string } | null>(
    routeTab ?? null,
  );
  const previousPreview = useRef({ tab: previewTab, activation: previewActivation });
  const seenToggle = useRef(workspace?.toggleRequest);
  const id = useId();

  useLayoutEffect(() => {
    const previous = previousRoute.current;
    if (currentRoute === previous?.kind && routeTarget === previous.target) return;
    const wasClose = nextRouteFromClose.current;
    nextRouteFromClose.current = false;
    previousRoute.current =
      currentRoute && routeTarget ? { kind: currentRoute, target: routeTarget } : null;
    if (currentRoute && routeTarget) {
      const next = { kind: currentRoute, target: routeTarget };
      setRoutes((items) =>
        items.some((item) => item.kind === currentRoute)
          ? items.map((item) => (item.kind === currentRoute ? next : item))
          : [...items, next],
      );
      if (!wasClose) {
        setActive(currentRoute);
        setCollapsed(false);
      }
    } else if (previous) {
      setRoutes((items) => items.filter((item) => item.kind !== previous.kind));
      setActive((selection) => (selection === previous.kind ? null : selection));
    }
  }, [currentRoute, routeTarget]);

  useLayoutEffect(() => {
    const previous = previousPreview.current;
    previousPreview.current = { tab: previewTab, activation: previewActivation };
    if (previewTab && (previewTab !== previous.tab || previewActivation !== previous.activation)) {
      setClosedTools((items) =>
        items.includes(previewTab) ? items.filter((item) => item !== previewTab) : items,
      );
      setActive(previewTab);
      setCollapsed(false);
    }
    if (!previewTab && previous.tab) {
      setActive((key) => (workbenchViews.some((item) => item.id === key) ? null : key));
    }
  }, [previewActivation, previewTab]);

  const availableTools =
    tools && preview
      ? workbenchViews.filter(({ id: key }) => key !== "terminal" || preview.workbench)
      : [];
  const toolTabs = availableTools.filter(({ id: key }) => !closedTools.includes(key));
  const hiddenTools = availableTools.filter(({ id: key }) => closedTools.includes(key));
  const routeTabs = routes.map((route) => ({
    id: route.kind,
    label: routeLabels[route.kind],
    icon: route.kind === "task" ? TaskIcon : ThreadIcon,
  }));
  const tabs = [
    ...(inspecting
      ? [{ id: "summary" as const, label: "agents.turnSummary" as const, icon: LayersIcon }]
      : []),
    ...(collaboration
      ? [
          {
            id: "collaboration" as const,
            label: "conversationShell.leadRequestCard" as const,
            icon: StarIcon,
          },
        ]
      : []),
    ...routeTabs,
    ...toolTabs,
  ];
  const resume = collaboration ? "collaboration" : (currentRoute ?? previewTab ?? undefined);
  const selected =
    tabs.find((tab) => tab.id === active)?.id ?? resume ?? (inspecting ? "summary" : undefined);
  const activeTool = toolTabs.some((tab) => tab.id === selected);
  const hasContent = !!(
    inspecting ||
    collaboration ||
    content.secondary ||
    previewTab ||
    routes.length ||
    activeTool
  );
  const showRight = hasContent && !collapsed;
  const stacked = compact || fullscreen;
  const surface: WorkspaceSurface = !showRight
    ? "hidden"
    : selected === "summary"
      ? "summary"
      : selected === "collaboration"
        ? "collaboration"
        : activeTool
          ? "tools"
          : "routed";
  useLocalPreviewOverlay(addMenuOpen && showRight && hiddenTools.length > 0);

  useLayoutEffect(() => {
    if (showRight && selected) {
      document
        .getElementById(id + "-" + selected)
        ?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      setAddMenuOpen(false);
    }
  }, [id, selected, showRight]);

  useLayoutEffect(() => {
    const command = workspace?.toggleRequest;
    if (seenToggle.current === command) return;
    seenToggle.current = command;
    if (hasContent) setCollapsed((value) => !value);
    else if (tools && preview) preview.showTab("files");
  }, [hasContent, preview, tools, workspace?.toggleRequest]);

  const activeClose = useRef<(() => boolean) | null>(null);
  const closeActive = useCallback(() => activeClose.current?.() ?? false, []);

  useLayoutEffect(() => {
    if (workspace) workspace.onPresentation(workspace.scope, { surface, stacked, closeActive });
  }, [surface, stacked, closeActive, workspace?.onPresentation, workspace?.scope]);

  const revealRoute = useCallback(
    (kind: "task" | "thread", target: string) => {
      if (kind !== currentRoute || target !== routeTarget) return;
      setActive(kind);
      setCollapsed(false);
    },
    [currentRoute, routeTarget],
  );

  const openRouted = (tab: RoutedWorkspaceTab) => {
    if (currentRoute === tab.kind && routeTarget === tab.target) {
      setActive(tab.kind);
      return;
    }
    switch (tab.kind) {
      case "thread":
        nav.openThread(tab.target);
        break;
      case "conversation":
        nav.openSide(tab.target);
        break;
      case "task":
        nav.openTask(tab.target);
        break;
      case "agent":
        nav.openAgentPanel(tab.target);
        break;
      case "human":
        nav.openHumanPanel(tab.target);
        break;
      case "settings":
        nav.openChannelSettings(tab.target);
        break;
    }
  };

  const selectTab = (key: TabId) => {
    const route = routes.find((item) => item.kind === key);
    if (route) openRouted(route);
    else if (key === "collaboration" || key === "summary") setActive(key);
    else if (toolTabs.some((tab) => tab.id === key)) preview?.showTab(key as WorkbenchId);
  };

  useLayoutEffect(() => {
    if (!pendingRoute) return;
    setPendingRoute(null);
    openRouted(pendingRoute);
  }, [pendingRoute]);

  const openCollaboration = (sourceId: string) => {
    setCollaboration(sourceId);
    setActive("collaboration");
    setCollapsed(false);
  };
  const focusTab = (tab: TabId | undefined) => {
    requestAnimationFrame(() => {
      const button = tab ? document.getElementById(id + "-" + tab) : null;
      const fallback = document.querySelector<HTMLButtonElement>("[data-workbench-sidebar-toggle]");
      const composer = primaryPane.current?.querySelector<HTMLElement>(
        "[data-composer-input]:not([disabled]):not([contenteditable=false])",
      );
      const target = [button, addButton.current, fallback, composer, primaryPane.current].find(
        (element) => element?.getClientRects().length && !element.closest("[inert]"),
      );
      target?.focus({ preventScroll: true });
    });
  };

  const closeTab = (key: TabId, moveFocus = true) => {
    const index = tabs.findIndex((tab) => tab.id === key);
    if (index < 0) return false;
    const restoreThread =
      key === selected && key === currentRoute && key === "task" && !!route.threadRootId;
    // Closing the inspector must not launch an unopened file or terminal tab.
    const next =
      key === "summary" && selected === key
        ? resume
        : restoreThread
          ? "thread"
          : key === selected
            ? (tabs[index + 1] ?? tabs[index - 1])?.id
            : selected;
    if (key === "summary") {
      setSummary(null);
      setHighlights([]);
    } else if (key === "collaboration") {
      setCollaboration(null);
    } else if (key === "files" || key === "web" || key === "terminal") {
      setClosedTools((items) => [...items, key]);
      preview?.closeTab(key);
    } else {
      const closeInRouter = {
        thread: route.threadRootId && nav.closeThread,
        conversation: route.sideConversationId && nav.closeSide,
        task: route.taskDetailId && nav.closeTask,
        agent: route.agentPanelId && nav.closeAgentPanel,
        human: route.humanPanelId && nav.closeHumanPanel,
        settings: route.channelSettingsId && nav.closeChannelSettings,
      }[key];
      // A close originating from this tab strip chooses the next view below.
      // The URL can also restore an underlying thread when an overlay closes.
      nextRouteFromClose.current =
        !!closeInRouter && key === currentRoute && next !== undefined && !restoreThread;
      if (closeInRouter && !closeInRouter()) {
        nextRouteFromClose.current = false;
        return true;
      }
      setRoutes((items) => items.filter((item) => item.kind !== key));
    }
    if (key === selected && !restoreThread) {
      setActive(next ?? null);
      const nextRouted = routes.find((item) => item.kind === next);
      if (nextRouted) setPendingRoute(nextRouted);
      else if (next && toolTabs.some((tab) => tab.id === next))
        preview?.showTab(next as WorkbenchId);
    }
    if (moveFocus) focusTab(next);
    return true;
  };
  activeClose.current = () => (showRight && selected ? closeTab(selected) : false);
  const selectDefault = () => {
    if (selected || !routes.length) return;
    openRouted(routes[routes.length - 1]!);
  };
  useLayoutEffect(selectDefault);

  const right = hasContent ? (
    <div
      data-conversation-workspace
      className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-bg-base"
    >
      <div className="flex min-w-0 shrink-0 items-center gap-1 border-b border-border-subtle px-2 py-1">
        <div
          role="tablist"
          aria-label={t("conversationShell.workspaceTabs")}
          className="scrollbar-hide flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(null);
          }}
          onKeyDown={(event) => {
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
            );
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            if (index < 0) return;
            if (event.key === "Delete") {
              const key = buttons[index]?.dataset.workspaceTab as TabId | undefined;
              if (key) {
                event.preventDefault();
                closeTab(key);
              }
              return;
            }
            const next =
              event.key === "ArrowRight"
                ? (index + 1) % buttons.length
                : event.key === "ArrowLeft"
                  ? (index + buttons.length - 1) % buttons.length
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? buttons.length - 1
                      : -1;
            if (next < 0) return;
            event.preventDefault();
            buttons[next]?.focus();
          }}
        >
          {tabs.map(({ id: key, label, icon: Icon }) => {
            const isSelected = key === selected;
            return (
              <div
                key={key}
                role="presentation"
                className={cn(
                  "group/tab flex h-8 shrink-0 items-center rounded-lg transition-colors hover:bg-bg-hover focus-within:bg-bg-hover",
                  isSelected && "bg-bg-hover",
                )}
              >
                <button
                  id={id + "-" + key}
                  data-workspace-tab={key}
                  type="button"
                  role="tab"
                  aria-controls={id + "-panel"}
                  aria-selected={isSelected}
                  tabIndex={key === (focusedTab ?? selected) ? 0 : -1}
                  onFocus={() => setFocusedTab(key)}
                  className="flex h-full items-center gap-1.5 whitespace-nowrap rounded-l-lg pl-2 pr-1 text-xs font-medium text-text-secondary hover:text-text-primary focus-outline aria-selected:text-text-primary"
                  onClick={() => selectTab(key)}
                >
                  <Icon aria-hidden className="size-3.5" />
                  {t(label)}
                  {key === "web" && !!browserTasks?.length && (
                    <span className="rounded-md bg-accent-soft px-1 text-xs text-accent">
                      {browserTasks.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={t("conversationShell.closeTab", { name: t(label) })}
                  title={t("conversationShell.closeTab", { name: t(label) })}
                  className={cn(
                    "mr-0.5 grid size-6 place-items-center rounded-md text-text-muted transition-opacity hover:bg-bg-selected hover:text-text-primary focus-outline",
                    !isSelected &&
                      "opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 pointer-coarse:opacity-100",
                  )}
                  onClick={() => closeTab(key)}
                >
                  <CloseIcon aria-hidden className="size-3" />
                </button>
              </div>
            );
          })}
        </div>
        {hiddenTools.length > 0 && (
          <AppDropdownMenu
            onOpenChange={setAddMenuOpen}
            trigger={
              <button
                ref={addButton}
                type="button"
                aria-label={t("conversationShell.workspaceAddTab")}
                title={t("conversationShell.workspaceAddTab")}
                className="grid size-8 shrink-0 place-items-center rounded-lg text-text-secondary hover:bg-bg-hover focus-outline"
              >
                <PlusIcon aria-hidden className="size-4" />
              </button>
            }
          >
            {hiddenTools.map(({ id: key, label, icon: Icon }) => (
              <AppDropdownMenuItem
                key={key}
                icon={<Icon className="size-3.5" />}
                onSelect={() => {
                  setAddMenuOpen(false);
                  preview?.showTab(key);
                  focusTab(key);
                }}
              >
                {t(label)}
              </AppDropdownMenuItem>
            ))}
          </AppDropdownMenu>
        )}
      </div>
      <div
        id={id + "-panel"}
        role="tabpanel"
        aria-labelledby={selected ? id + "-" + selected : undefined}
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        <div
          hidden={surface !== "routed"}
          className={surface === "routed" ? "flex min-h-0 min-w-0 flex-1" : "hidden"}
        >
          <PageLiveBoundary visible={surface === "routed"}>{content.secondary}</PageLiveBoundary>
        </div>
        <div
          ref={setSlot}
          className={surface === "collaboration" ? "flex min-h-0 min-w-0 flex-1" : "hidden"}
        />
        {surface === "summary" && inspecting && (
          <ChatTurnSidebar
            key={room}
            room={room}
            selection={summary.selection}
            onSelect={(selection) => setSummary({ room, selection })}
            onHighlight={setHighlights}
          />
        )}
        {tools && preview && (
          <LocalPreviewPanel
            embedded
            visible={showRight && activeTool}
            browserTasks={browserTasks}
            chatTarget={tools.chatTarget}
          />
        )}
      </div>
    </div>
  ) : null;

  return (
    <CollaborationWorkspaceContext.Provider
      value={{
        sourceId: collaboration,
        slot,
        open: openCollaboration,
        close: () => {
          closeTab("collaboration", false);
        },
        closeTask: () => closeTab("task"),
        revealRoute,
      }}
    >
      <TurnWorkspace.Provider
        value={
          room
            ? {
                room,
                visible: surface === "summary",
                highlights: surface === "summary" ? highlights : [],
                open: (selection) => {
                  setSummary({ room, selection });
                  setActive("summary");
                  setCollapsed(false);
                },
                close: () => closeTab("summary"),
              }
            : null
        }
      >
        <SplitPane
          left={
            <div ref={primaryPane} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1">
              <PageLiveBoundary visible={!stacked || !showRight}>
                {content.primary}
              </PageLiveBoundary>
            </div>
          }
          right={right}
          rightOpen={showRight}
          stacked={stacked}
          storageKey={storageKey + ".workspace"}
          defaultRatio={0.65}
          minRatio={0.45}
          maxRatio={0.78}
          minLeftWidth={380}
          minRightWidth={300}
          resizeLabel={t("conversationShell.workspaceResize")}
        />
      </TurnWorkspace.Provider>
    </CollaborationWorkspaceContext.Provider>
  );
}
