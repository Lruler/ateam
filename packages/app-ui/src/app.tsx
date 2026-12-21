import { MobileHeaderProvider, MobileHeaderScope } from "@/components/layout/mobile-header-slot";
import { useAppOptions } from "./app-options";
import { NavigationLaunch } from "@/navigation/launch";
import { NavigationProvider, useNavigationDriver } from "@/navigation/provider";
import { scopedStudioUrl as studioLink } from "@/navigation/project-studio";
import { useLocation } from "react-router-dom";
import { PageBarHost } from "@/navigation/page-bar";
import { PageStack } from "@/navigation/page-stack";
import { useCompactLayout } from "@/navigation/layout";
import { getPlatform } from "@/platform";
import { MobileHeader, MobileTabBar } from "@/components/layout/mobile-shell";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ShutdownOverlay } from "@/features/app-shell/shutdown-overlay";
import { ChatShell, isChatSidebarPage } from "@/pages/chat/chat-shell";
import { ChatPeekSidebar } from "@/pages/chat/chat-peek-sidebar";
import { ActivityShell } from "@/pages/activity/activity-shell";
import { TaskShell } from "@/pages/task/task-shell";
import { useConversationShell } from "@/features/conversation-shell/use-conversation-shell";
import {
  renderConversationPanes,
  type ConversationContent,
  type WorkspacePresentation,
} from "@/features/conversation-shell/conversation-content";
import { ScopedMembersPage } from "@/features/conversations/scoped-members-page";
import { useApplicationSignals } from "@/features/app-shell/application-signals";
import { AgentShell } from "@/pages/agent/agent-shell";
import { ComputerShell } from "@/pages/computer/computer-shell";
import { Toaster } from "sonner";
import { useProjectStudio } from "@/features/app-shell/use-project-studio";
import { DEFAULT_TASK_FILTERS } from "@/features/tasks/model/task-filters";
import { useBoardCounts } from "@/features/tasks/hooks/use-board";

import { WorkNavigation } from "@/components/layout/work-navigation";
import { NavRail } from "@/components/layout/nav-rail";
import { SectionLayer } from "@/components/layout/section-layer";
import { SidebarLayoutProvider } from "@/components/layout/sidebar-slot";
import { useResizableWidth } from "@/hooks/use-resizable-width";
import { useSidebarStyle } from "@/features/conversation-shell/use-sidebar-style";
import { Titlebar } from "@/components/layout/titlebar";
import { TitlebarSearch, type TitlebarSearchNav } from "@/features/search/titlebar-search";
import { NativeTitlebar } from "@/features/app-shell/native-titlebar";
import { useAppearance } from "@/features/appearance/use-appearance";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useRuntimeEpochPromotion,
  useViewerAvatarObjectUrl,
  useViewerUser,
} from "@/features/session/hooks";
import { useServerEnvironment } from "@/features/session/server-environment";
import { EmbeddedProfileSetupGate } from "@/features/app-shell/embedded-profile-setup-gate";
import { RegistrationGate } from "@/features/app-shell/registration-gate";
import { UpdateRequiredGate } from "@/features/app-shell/update-required-gate";
import { AppStatusBanner } from "@/features/app-shell/app-status-banner";
import { SettingsShell } from "@/pages/settings/settings-shell";
import { MeShell } from "@/pages/me/me-shell";
import { shouldSecondaryFullscreen } from "@/features/conversation-shell/model/secondary-pane";
import { LAST_CHANNEL_KEY, clearPlaceMemory } from "@/features/app-shell/place-memory";
import { toasterTypedIcons } from "@/lib/toast-icons";
import { AppUpdateDialog } from "@/features/app-update/app-update-dialog";
import {
  hasActionableUpdate,
  openAppUpdateDialog,
  useAppUpdateState,
} from "@/features/app-update/app-update-store";
import { t, useLocale } from "@/lib/i18n";
import { desktopTitlebarContext } from "@/features/app-shell/desktop-titlebar-context";
import { useDraftCounterpart } from "@/features/direct-pairs/use-draft-counterpart";
import { presentCounterpart } from "@/features/direct-pairs/counterpart-presentation";
import {
  LocalPreviewProvider,
  useLocalPreview,
} from "@/features/local-preview/local-preview-context";
import { useWorkbenchProjectScope } from "@/features/local-preview/workbench-project-scope";
import { LocalPreviewDock } from "@/features/local-preview/local-preview-panel";
import { WorkbenchSidebarButton } from "@/features/local-preview/studio-tools";

const TeamWorkPage = lazy(() =>
  import("@/pages/team-work/team-work-page").then((m) => ({ default: m.TeamWorkPage })),
);
const ProjectsSection = lazy(() =>
  import("@/pages/projects/projects-section").then((m) => ({ default: m.ProjectsSection })),
);

export { LAST_CHANNEL_KEY, clearPlaceMemory };

/** The update dialog sits outside every gate: updating must not need a session or a compatible server. */
export function AppRoot(props: { initialNavigationUrl?: string }): JSX.Element {
  return (
    <>
      <App {...props} />
      <AppUpdateDialog />
    </>
  );
}

export function App({
  initialNavigationUrl = "",
}: { initialNavigationUrl?: string } = {}): JSX.Element {
  const { appearance } = useAppearance();
  const {
    loginFirst,
    showServerAddress = false,
    localOnly = false,
    home = "/chat",
  } = useAppOptions();

  useRuntimeEpochPromotion();

  const viewer = useViewerUser();
  const environment = useServerEnvironment();
  const features = environment.data?.features ?? null;
  const signupEnabled = features?.signup_enabled ?? false;
  // The embedded local server has no account recovery, so the entry is absent there.
  const passwordRecovery =
    environment.data?.mode === "remote"
      ? features?.password_recovery_enabled
        ? ("enabled" as const)
        : ("disabled" as const)
      : undefined;
  const retry = (): void => {
    void viewer.refetch();
    void environment.refetch();
  };
  const [navigationLaunch] = useState(() => new NavigationLaunch(initialNavigationUrl, home));
  const [hasSignedIn, setHasSignedIn] = useState(false);
  const authenticated = Boolean(viewer.data && "id" in viewer.data);
  useEffect(() => {
    if (authenticated) setHasSignedIn(true);
  }, [authenticated]);

  // Three-way render: loading → registration gate → registered shell.
  // Critical: each branch returns BEFORE any further hooks, and the
  // shell lives in a separate component (`RegisteredAppShell`) so the
  // hook order is stable inside `App` across re-renders. If we kept
  // the shell hooks inline here, the post-registration render would
  // call dozens more hooks than the pre-registration render and React
  // would crash with "Rendered more hooks than during the previous
  // render".
  // A relaunch (the OS reclaims the WebView in the background) starts with no
  // session answer. Until it arrives, paint the bare canvas the native launch
  // screen already shows: a signed-in user must not see the login form flash.
  if (loginFirst && !viewer.data) {
    return <div className="h-screen w-screen bg-bg-base" />;
  }
  if (!viewer.data) {
    return (
      <div className="grid h-screen w-screen place-items-center bg-bg-base text-xs text-text-muted">
        {t("common.loading")}
      </div>
    );
  }

  // Reached only before anyone signed in this session: a signed-in viewer keeps
  // the app and the status banner reports the connection instead.
  if (isBackendUnreachable(viewer.data)) {
    return (
      <RegistrationGate
        signupEnabled={false}
        preferLogin
        autoFocus={!loginFirst}
        connectionStatus={viewer.data.message}
        connectionChecking={viewer.isFetching}
        connectionReady={false}
        showServerAddress={!localOnly}
        onRetry={retry}
      />
    );
  }

  if (isUpdateRequired(viewer.data)) {
    return (
      <UpdateRequiredGate
        direction={viewer.data.direction}
        serverApiEpoch={viewer.data.server_api_epoch}
        onRetry={() => {
          void viewer.refetch();
        }}
      />
    );
  }
  if (isRegistrationRequired(viewer.data)) {
    // Signup or login is chosen once on mount, so wait for the server's answer.
    if (environment.isPending) {
      return <div className="h-screen w-screen bg-bg-base" />;
    }
    return (
      <RegistrationGate
        signupEnabled={signupEnabled}
        passwordRecovery={passwordRecovery}
        preferLogin={loginFirst || hasSignedIn}
        autoFocus={!loginFirst}
        connectionChecking={viewer.isFetching}
        showServerAddress={showServerAddress}
        onRetry={retry}
      />
    );
  }
  // slack-dark is our only dark theme; studio-light / poster are light. sonner
  // then picks the matching default scale for the parts our token overrides in
  // chrome.css don't cover (e.g. any action/close button greys).
  return (
    <EmbeddedProfileSetupGate key={viewer.data.id} viewerId={viewer.data.id}>
      <NavigationProvider launch={navigationLaunch} dark={appearance.theme === "slack-dark"}>
        <PageBarHost>
          <LocalPreviewProvider>
            <RegisteredAppShell
              toasterTheme={appearance.theme === "slack-dark" ? "dark" : "light"}
              darkFrame={appearance.theme === "poster"}
            />
          </LocalPreviewProvider>
        </PageBarHost>
      </NavigationProvider>
    </EmbeddedProfileSetupGate>
  );
}

/**
 * Toast viewport insets (#task:1824 — notifications moved from the bottom-right
 * to the top-right).
 *
 * Top clears `--titlebar-height` instead of sitting on it: the titlebar is a
 * window-DRAG region, and a float parked over it both reads as "on top of the
 * chrome" and hands its own clicks to the window drag unless it opts out
 * (`AppStatusBanner` has to). Starting below the bar avoids that whole class,
 * and top-right of the CONTENT area is what "in-app" means anyway. Right inset
 * matches the titlebar's trailing spacer so the toast's edge lines up with the
 * chrome above it.
 *
 * `mobileOffset` is spelled out because the main window has no `minWidth`:
 * under 600px sonner swaps to its mobile insets (default 16px all round) and
 * would land back on the titlebar. All four keys are set in both objects —
 * sonner only writes the keys it is given, and its mobile rules compute
 * `width: calc(100% - var(--mobile-offset-left) * 2)`, which breaks on an
 * unset var.
 */
const TOAST_TOP = "calc(var(--titlebar-height) + env(safe-area-inset-top, 0px) + 8px)";
const TOAST_OFFSET = {
  top: TOAST_TOP,
  right: "12px",
  bottom: "24px",
  left: "24px",
} as const;
const TOAST_MOBILE_OFFSET = {
  top: TOAST_TOP,
  right: "16px",
  bottom: "16px",
  left: "16px",
} as const;

const workbenchTabTitle = {
  files: "messages.workbenchFiles",
  terminal: "messages.workbenchTerminal",
  web: "messages.studioBrowser",
} as const;

function RegisteredAppShell({
  toasterTheme,
  darkFrame,
}: {
  toasterTheme: "light" | "dark";
  /** The theme's window frame is dark (poster's wall). */
  darkFrame: boolean;
}): JSX.Element {
  const compact = useCompactLayout();
  const { pathname, search } = useLocation();
  const { canBack, back } = useNavigationDriver();
  useLocale();
  const signals = useApplicationSignals();
  const { navRailDots, reminderCount } = signals;
  const appUpdateState = useAppUpdateState();
  const localPreview = useLocalPreview();
  const [workspacePresentation, setWorkspacePresentation] = useState<
    (WorkspacePresentation & { scope: string }) | null
  >(null);
  const onWorkspacePresentation = useCallback(
    (scope: string, presentation: WorkspacePresentation) => {
      setWorkspacePresentation((current) =>
        current?.scope === scope &&
        current.surface === presentation.surface &&
        current.stacked === presentation.stacked &&
        current.closeActive === presentation.closeActive
          ? current
          : { scope, ...presentation },
      );
    },
    [],
  );
  const [workspaceToggle, setWorkspaceToggle] = useState(0);
  const presentation =
    workspacePresentation?.scope === pathname ? workspacePresentation : undefined;
  const visibleSurface = presentation?.surface;
  const conversation = useConversationShell(signals, false, presentation);
  const viewerAvatarObjectUrl = useViewerAvatarObjectUrl();
  const {
    toggleWorkspaceSidebar,
    sidebarToggle,
    nav,
    appSection,
    workspaceSidebarVisible,
    selectedWorkspace,
    openAgentConversation,
    deferredSection,
    handleJumpToMessage,
    handleMessageAgent,
    resolveNavWorkspaceId,
  } = conversation.app;
  const panes = renderConversationPanes(conversation.panes);
  const nativeTitlebar = getPlatform().titlebar;
  const chromeMode = appSection === "activity" ? "activity" : "chat";
  const explorer = !compact && !getPlatform().navigation;

  // Recent rows carry a preview line, so that style keeps its own, wider width.
  const sidebarStyle = useSidebarStyle();
  const sidebarWidth = useResizableWidth({
    storageKey:
      sidebarStyle === "recent"
        ? "ateam.layout.sidebar-width.recent"
        : "ateam.layout.sidebar-width",
    defaultWidth: sidebarStyle === "recent" ? 320 : 240,
    min: 230,
    max: 400,
    cssVar: "--sidebar-width",
  });
  const searchNav: TitlebarSearchNav = {
    onJumpMessage: handleJumpToMessage,
    onOpenConversation: (workspaceId, channelId) => {
      const navWorkspaceId = resolveNavWorkspaceId(workspaceId, channelId);
      if (navWorkspaceId) nav.toChannel(navWorkspaceId, channelId);
    },
    onOpenWorkspace: nav.toWorkspace,
    onOpenDirectPair: nav.toDirect,
    onOpenDirectDraft: nav.toDirectDraft,
    onOpenAdvanced: (query) => nav.toChatSearch(query ? { q: query } : undefined),
  };
  const fullscreen = shouldSecondaryFullscreen(
    conversation.app.secondaryDescriptor,
    conversation.app.routeFullscreen,
  );
  const route = conversation.chat.route;
  const studio = useProjectStudio();
  useWorkbenchProjectScope(route.workspaceId, studio.projects);
  const contextualChrome = explorer && !nativeTitlebar;
  const { counterpart: draftCounterpart } = useDraftCounterpart(
    contextualChrome ? route.directDraftTarget : null,
  );
  const draftLabel = draftCounterpart ? presentCounterpart(draftCounterpart).label : undefined;
  const titlebarContext = contextualChrome
    ? desktopTitlebarContext(conversation, studio, pathname, search, draftLabel)
    : undefined;
  const showWorkNavigation =
    appSection === "work" &&
    !(route.channelId || route.taskDetailId || route.threadRootId || route.sideConversationId);
  const previewScope = JSON.stringify([
    route.section,
    localPreview?.projectId,
    route.chatView,
    route.workspaceId,
    route.channelId,
    route.directConversationId,
  ]);
  const previousPreviewScope = useRef(previewScope);
  useLayoutEffect(() => {
    const previous = previousPreviewScope.current;
    previousPreviewScope.current = previewScope;
    if (localPreview?.tab && previous !== previewScope) localPreview.close(false);
  }, [localPreview, previewScope]);
  const inConversation =
    (appSection === "chat" &&
      conversation.chat.view === "channel" &&
      !isChatSidebarPage(conversation.chat, panes)) ||
    (appSection === "activity" && conversation.activity.selectedChannelId != null);
  const primary = conversation.panes.primary;
  const chatTarget =
    inConversation && primary.kind === "conversation" ? primary.props.conversation : null;
  const content: ConversationContent = {
    ...panes,
    workspace: {
      scope: pathname,
      tools: inConversation && localPreview ? { chatTarget } : null,
      toggleRequest: workspaceToggle,
      onPresentation: onWorkspacePresentation,
    },
  };

  return (
    <SidebarLayoutProvider
      value={{ pane: conversation.chat.workspaceSidebarPane, width: sidebarWidth }}
    >
      <MobileHeaderProvider section={appSection}>
        <div
          className="app-shell flex h-screen w-screen flex-col overflow-hidden"
          data-desktop-chrome={contextualChrome ? "contextual" : undefined}
          style={{
            backgroundImage: "var(--app-paper, none)",
            backgroundSize: "100vw 100vh",
            backgroundRepeat: "no-repeat",
          }}
        >
          {compact ? (
            <MobileHeader
              hideFallback={appSection === "chat" && isChatSidebarPage(conversation.chat, content)}
              pageHasOwnHeader={appSection === "members" && !!route.memberScope}
            />
          ) : nativeTitlebar ? (
            <NativeTitlebar
              titlebar={nativeTitlebar}
              sidebarShown={sidebarToggle ? workspaceSidebarVisible : null}
              archived={selectedWorkspace?.archived_at != null}
              onToggleSidebar={toggleWorkspaceSidebar}
              searchNav={searchNav}
              darkFrame={darkFrame}
            />
          ) : (
            <Titlebar
              workspaceArchivedAt={selectedWorkspace?.archived_at ?? null}
              workspaceSidebarVisible={workspaceSidebarVisible}
              onToggleWorkspaceSidebar={toggleWorkspaceSidebar}
              chromeMode={chromeMode}
              sidebarToggle={sidebarToggle}
              context={titlebarContext}
              onBack={contextualChrome && canBack ? back : undefined}
              search={explorer ? undefined : <TitlebarSearch nav={searchNav} />}
              actions={
                localPreview ? (
                  <div data-titlebar-workbench>
                    {!inConversation && contextualChrome && localPreview.tab && (
                      <span>{t(workbenchTabTitle[localPreview.tab])}</span>
                    )}
                    <WorkbenchSidebarButton
                      preview={localPreview}
                      open={
                        inConversation ? !!visibleSurface && visibleSurface !== "hidden" : undefined
                      }
                      onToggle={
                        inConversation ? () => setWorkspaceToggle((value) => value + 1) : undefined
                      }
                    />
                  </div>
                ) : undefined
              }
            />
          )}
          <div
            data-app-frame
            className="relative flex min-w-0 flex-1 overflow-hidden"
            style={{
              padding: "0 var(--frame-padding, 0) var(--frame-padding, 0)",
              gap: "var(--frame-padding, 0)",
            }}
          >
            {explorer && (
              <NavRail
                current={appSection}
                reminderCount={reminderCount}
                update={
                  hasActionableUpdate(appUpdateState)
                    ? { label: t("ui.updateAteam"), onClick: openAppUpdateDialog }
                    : null
                }
                onOpenAgents={() => nav.toUtilitySection("members")}
                onOpenTasks={() => nav.go(studioLink("inbox", ""))}
                agentDirectoryActive={appSection === "members" && !route.memberScope}
                search={<TitlebarSearch nav={searchNav} iconOnly />}
                conversations={(navigationActions) => (
                  <ChatPeekSidebar
                    model={conversation.chat}
                    activeWorkspaceId={studio.project}
                    navigationActions={navigationActions}
                  />
                )}
                studio={studio}
              />
            )}
            <div
              data-section-sheet=""
              data-native-work-navigation={
                showWorkNavigation && compact && getPlatform().pageBar ? "" : undefined
              }
              className="flex min-w-0 flex-1 flex-col"
            >
              {showWorkNavigation && (
                <WorkNavigation
                  studio={studio}
                  reviewCount={studio.project && <ReviewCount project={studio.project} />}
                />
              )}
              <div className="flex min-h-0 min-w-0 flex-1" style={{ gap: "var(--pane-gap)" }}>
                <PageStack>
                  <>
                    {deferredSection === "me" && (
                      <SectionLayer visible={appSection !== "chat"}>
                        <MobileHeaderScope section="me">
                          <MeShell />
                        </MobileHeaderScope>
                      </SectionLayer>
                    )}
                    {deferredSection === "settings" && (
                      <SectionLayer visible={appSection !== "chat"}>
                        <MobileHeaderScope section="settings">
                          <SettingsShell />
                        </MobileHeaderScope>
                      </SectionLayer>
                    )}
                    {deferredSection === "work" && (
                      <SectionLayer visible={appSection === "work"}>
                        <MobileHeaderScope section="work">
                          <Suspense
                            fallback={
                              <div role="status" className="m-auto text-sm text-text-muted">
                                {t("common.loading")}
                              </div>
                            }
                          >
                            <TeamWorkPage
                              projectScope={studio.project}
                              onJump={handleJumpToMessage}
                            />
                          </Suspense>
                        </MobileHeaderScope>
                      </SectionLayer>
                    )}
                    {deferredSection === "projects" && (
                      <SectionLayer visible={appSection === "projects"}>
                        <MobileHeaderScope section="projects">
                          <Suspense
                            fallback={
                              <div role="status" className="m-auto text-sm text-text-muted">
                                {t("common.loading")}
                              </div>
                            }
                          >
                            <ProjectsSection onJump={handleJumpToMessage} />
                          </Suspense>
                        </MobileHeaderScope>
                      </SectionLayer>
                    )}
                    <MobileHeaderScope section="tasks">
                      <TaskShell
                        mounted={deferredSection === "tasks"}
                        visible={appSection !== "chat"}
                        onJump={handleJumpToMessage}
                      />
                    </MobileHeaderScope>
                    <MobileHeaderScope section="members">
                      {route.memberScope ? (
                        <SectionLayer visible={appSection === "members"}>
                          <ScopedMembersPage
                            key={route.memberScope.kind + ":" + route.memberScope.id}
                            scope={route.memberScope}
                            projectName={
                              studio.projects.find(
                                (project) => project.id === route.memberScope?.id,
                              )?.name
                            }
                          />
                        </SectionLayer>
                      ) : (
                        <AgentShell
                          mounted={deferredSection === "members"}
                          visible={appSection !== "chat"}
                          onMessageAgent={handleMessageAgent}
                          onOpenConversation={openAgentConversation}
                        />
                      )}
                    </MobileHeaderScope>
                    <MobileHeaderScope section="computers">
                      <ComputerShell
                        mounted={deferredSection === "computers"}
                        visible={appSection !== "chat"}
                      />
                    </MobileHeaderScope>
                    <MobileHeaderScope section="activity">
                      <ActivityShell
                        model={conversation.activity}
                        content={content}
                        fullscreen={fullscreen}
                      />
                    </MobileHeaderScope>
                    <MobileHeaderScope section="chat">
                      <ChatShell
                        explorer={explorer}
                        reminderCount={reminderCount}
                        onOpenReminders={nav.toActivity}
                        model={conversation.chat}
                        content={content}
                        fullscreen={fullscreen}
                      />
                    </MobileHeaderScope>
                  </>
                </PageStack>
                {!inConversation && localPreview?.tab ? <LocalPreviewDock /> : null}
              </div>
            </div>
          </div>

          {/* With a native tab bar this renders nothing and only syncs badges,
           * which the bar needs in every layout. */}
          {(compact || getPlatform().navigation) && (
            <MobileTabBar dots={navRailDots} avatarObjectUrl={viewerAvatarObjectUrl} />
          )}

          {/* Toast surface follows the active theme: `theme` picks sonner's
           * light/dark default scale, and chrome.css maps its fill / text /
           * border / radius onto our tokens (poster gets the ink frame). No
           * `richColors` — that paints the whole toast in sonner's own hue
           * palette; instead the surface stays neutral and the type icon carries
           * the semantic, matching AppStatusBanner. Icons come from the shared
           * lib/toast-icons authority; only sonner's typed levels have map slots
           * here — neutral `toast()` calls pass their own icon from the same
           * table. */}
          <Toaster
            position="top-right"
            theme={toasterTheme}
            icons={toasterTypedIcons}
            offset={TOAST_OFFSET}
            mobileOffset={TOAST_MOBILE_OFFSET}
          />

          <AppStatusBanner />

          <ShutdownOverlay />
        </div>
      </MobileHeaderProvider>
    </SidebarLayoutProvider>
  );
}
function ReviewCount({ project }: { project: string }) {
  const counts = useBoardCounts({ ...DEFAULT_TASK_FILTERS, workspaceId: project });
  return counts.known && counts.value.in_review > 0 ? <b>{counts.value.in_review}</b> : null;
}
