import { AgentActivitySkeleton } from "./agent-loading";
import { ProfileSkeleton } from "@/features/profile/profile-skeleton";
import "./agent-page.css";
import { AgentPageLayout } from "./agent-page-layout";
import {
  normalizeAgentSideSection,
  resolveAgentSideSection,
  visibleAgentSideSections,
  type AgentSideSection,
} from "../model/side-section-access";
import { useEffect, useState } from "react";
import type { AgentDto, AgentPublicDto, AgentRuntimeStateDto } from "@ateam/shared";
import { SidePanelHeader } from "@/components/layout/side-panel-header";
import { AgentHeader } from "./agent-header";
import { AgentProfileCard } from "./agent-profile-card";
import { scopedStudioUrl } from "@/navigation/project-studio";
import { useNav } from "@/router";
import { AgentSettingsPane } from "./agent-settings-pane";
import { AgentActivityPane } from "./agent-activity-pane";
import { AgentActivityTimeline, AgentStreamActivityTimeline } from "./agent-activity-timeline";
import { AgentChatsPane } from "./agent-chats-pane";
import { agentSections, AgentSectionTabs, type AgentSection } from "./agent-section-tabs";
import { useAgent, useAgentRuntimeState } from "../hooks/hooks";
import { isPrivilegedAgent } from "../model/agent-read";
import {
  canAuditAgentChats,
  canManageAgentSchedules,
  canViewAgentFiles,
} from "../model/permissions";
import { isBackendUnreachable, isUpdateRequired, useViewerUser } from "@/features/session/hooks";
import { t } from "@/lib/i18n";
import { isNotFound } from "@/lib/by-id-selection";
import { Button } from "@/components/ui/button";

const SIDE_SECTION_STORAGE_KEY = "ateam:layout.agent-side-section";
export type AgentViewMode = "full" | "side";

function readSidePreference(): { section: AgentSection; settings: "files" | "mcp" } {
  try {
    const stored = localStorage.getItem(SIDE_SECTION_STORAGE_KEY);
    return {
      section: normalizeAgentSideSection(stored),
      settings: stored === "mcp" ? "mcp" : "files",
    };
  } catch {
    return { section: "activity", settings: "files" };
  }
}

interface AgentViewProps {
  agentId: string;
  mode?: AgentViewMode;
  activityRequest?: string;
  onDeleted: () => void;
  onOpenChat?: (target: { conversationId: string; workspaceId: string | null }) => void;
  onMessageAgent?: (agentId: string) => void;
  /** Docked activity follows this conversation; full mode provides its own picker. */
  contextConversationId?: string | null;
  /** Docked workspace memory follows this workspace, except for cross-conversation agents. */
  contextWorkspaceId?: string | null;
  onClose?: () => void;
}

export function AgentView({
  agentId,
  onDeleted,
  onOpenChat,
  onMessageAgent,
  mode = "full",
  activityRequest,
  contextConversationId = null,
  contextWorkspaceId = null,
  onClose,
}: AgentViewProps): JSX.Element {
  const nav = useNav();
  const agentQuery = useAgent(agentId);
  const publicView = agentQuery.data?.view === "public";
  const runtimeQuery = useAgentRuntimeState(agentId, {
    enabled: agentQuery.data?.view === "privileged",
  });
  const viewerQuery = useViewerUser();

  const [sidePreference] = useState(readSidePreference);
  const [selection, setSelection] = useState<Record<AgentViewMode, AgentSection>>(() => ({
    full: "activity",
    side: sidePreference.section,
  }));

  const section = selection[mode];
  const [chatAuditAgent, setChatAuditAgent] = useState<string | null>(null);
  const setSection = (next: AgentSection) => {
    setChatAuditAgent(null);
    setSelection((current) => ({ ...current, [mode]: next }));
  };

  const agent = agentQuery.data?.agent;
  const fullAgent = agentQuery.data?.view === "privileged" ? agentQuery.data.agent : undefined;
  const viewer =
    viewerQuery.data &&
    !isBackendUnreachable(viewerQuery.data) &&
    !isUpdateRequired(viewerQuery.data)
      ? viewerQuery.data
      : undefined;
  const canManageSchedules = Boolean(
    fullAgent && viewer && canManageAgentSchedules(viewer, fullAgent),
  );
  const canViewFiles = Boolean(fullAgent && viewer && canViewAgentFiles(viewer, fullAgent));
  const canAuditChats = Boolean(
    mode === "full" && fullAgent && viewer && canAuditAgentChats(viewer, fullAgent),
  );
  const visibleSections: AgentSection[] = publicView
    ? ["profile"]
    : visibleAgentSideSections(canViewFiles, canManageSchedules);
  const sections = agentSections().filter((item) => visibleSections.includes(item.id));
  const resolvedSection = publicView
    ? "profile"
    : resolveAgentSideSection(section, visibleSections);
  const effectiveSection = resolvedSection === "schedules" ? "activity" : resolvedSection;
  const showChatAudit = canAuditChats && chatAuditAgent === agentId;
  const dismissChatAudit = () => setChatAuditAgent(null);
  const showingSettings = !showChatAudit && effectiveSection === "settings";
  const settingsKey = `${mode}:${agentId}`;
  const [openedSettings, setOpenedSettings] = useState<string | null>(null);

  useEffect(() => {
    if (showingSettings) setOpenedSettings(settingsKey);
  }, [settingsKey, showingSettings]);

  useEffect(() => {
    if (mode === "full" && activityRequest) {
      setChatAuditAgent(null);
      setSelection((current) =>
        current.full === "activity" ? current : { ...current, full: "activity" },
      );
    }
  }, [mode, activityRequest]);

  useEffect(() => {
    if (mode !== "side") return;
    try {
      localStorage.setItem(SIDE_SECTION_STORAGE_KEY, section);
    } catch {
      // Selection remains usable when storage is unavailable.
    }
  }, [mode, section]);

  useEffect(() => {
    if (mode !== "side") {
      return;
    }

    const onFocus = (event: Event) => {
      const detail = (event as CustomEvent<AgentSideSectionFocusDetail>).detail;
      if (detail?.agentId === agentId) {
        setSelection((current) => ({ ...current, side: detail.section }));
      }
    };
    window.addEventListener(AGENT_SIDE_SECTION_FOCUS_EVENT, onFocus);
    return () => window.removeEventListener(AGENT_SIDE_SECTION_FOCUS_EVENT, onFocus);
  }, [agentId, mode]);

  const ready = !agentQuery.isLoading && !agentQuery.isError && agent;
  let body: JSX.Element | null;
  if (ready) {
    if (showChatAudit) {
      body = (
        <AgentChatsPane agentId={agent.id} onOpenChat={onOpenChat} onBack={dismissChatAudit} />
      );
    } else if (effectiveSection === "settings") {
      body = null;
    } else {
      body = (
        <AgentSectionContent
          mode={mode}
          section={effectiveSection}
          agent={agent}
          runtimeState={runtimeQuery.data}
          runtimePending={runtimeQuery.isLoading}
          runtimeError={runtimeQuery.isError}
          contextConversationId={contextConversationId}
          onOpenChat={onOpenChat}
        />
      );
    }
  } else if (agentQuery.isLoading) {
    body = <ProfileSkeleton agent />;
  } else if (agentQuery.isError && !isNotFound(agentQuery.error)) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-text-muted">
        <span>{t("agents.couldNotLoadAgent")}</span>
        <Button variant="neutral" size="sm" onClick={() => void agentQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-1 items-center justify-center text-sm text-text-muted">
        {t("agents.agentNotFound")}
      </div>
    );
  }

  return (
    <AgentPageLayout
      host={mode === "side" ? "side" : "agent"}
      header={
        ready ? (
          <AgentHeader
            mode={mode}
            agent={agent}
            runtimeState={runtimeQuery.isError ? undefined : runtimeQuery.data}
            onDeleted={onDeleted}
            onMessageAgent={onMessageAgent}
            onOpenChat={onOpenChat}
            contextConversationId={contextConversationId}
            onOpenChatAudit={canAuditChats ? () => setChatAuditAgent(agentId) : undefined}
            onClose={onClose}
          />
        ) : mode === "side" ? (
          <SidePanelHeader
            onClose={onClose}
            nativeBar={{
              title: "",
              subtitle: undefined,
              titleAction: null,
              actions: [],
              tabs: null,
              addTabs: null,
            }}
          >
            {null}
          </SidePanelHeader>
        ) : null
      }
      navigation={
        ready && !publicView ? (
          <AgentSectionTabs
            sections={sections}
            active={showChatAudit ? null : effectiveSection}
            onChange={(next: AgentSection) => {
              if (next === "schedules" && canManageSchedules)
                nav.go(scopedStudioUrl("rules", "") + "&executor=" + encodeURIComponent(agentId));
              else setSection(next);
            }}
          />
        ) : null
      }
    >
      {body}
      {ready &&
        fullAgent &&
        canViewFiles &&
        (showingSettings || openedSettings === settingsKey) && (
          <div
            key={settingsKey}
            hidden={!showingSettings}
            className="agent-section-scroll"
            data-scroll-root
          >
            <div className="agent-detail-column">
              <AgentSettingsPane
                agent={fullAgent}
                mode={mode}
                initialSection={mode === "side" ? sidePreference.settings : "runtime"}
                workspaceId={contextWorkspaceId}
              />
            </div>
          </div>
        )}
    </AgentPageLayout>
  );
}

function AgentSectionContent({
  mode,
  section,
  agent,
  runtimeState,
  runtimePending,
  runtimeError,
  contextConversationId,
  onOpenChat,
}: {
  mode: AgentViewMode;
  section: Exclude<AgentSection, "settings" | "schedules">;
  agent: AgentDto | AgentPublicDto;
  runtimeState: AgentRuntimeStateDto | undefined;
  runtimePending: boolean;
  runtimeError: boolean;
  contextConversationId: string | null;
  onOpenChat: AgentViewProps["onOpenChat"];
}): JSX.Element {
  if (section === "profile" || !isPrivilegedAgent(agent)) {
    return (
      <div className="agent-section-scroll" data-scroll-root>
        <div className="agent-detail-column">
          <AgentProfileCard agent={agent} />
        </div>
      </div>
    );
  }

  switch (section) {
    case "activity":
      return mode === "full" ? (
        <AgentActivityPane
          sessionScope={agent.session_scope}
          agentId={agent.id}
          state={runtimeState}
          runtimePending={runtimePending}
          runtimeError={runtimeError}
          onOpenChat={onOpenChat}
        />
      ) : (
        <AgentContextActivity
          agent={agent}
          runtimeState={runtimeState}
          conversationId={contextConversationId}
        />
      );
  }
}

function AgentContextActivity({
  agent,
  runtimeState,
  conversationId,
}: {
  agent: AgentDto;
  runtimeState: AgentRuntimeStateDto | undefined;
  conversationId: string | null;
}): JSX.Element {
  if (agent.session_scope === "agent") {
    return <AgentStreamActivityTimeline key={agent.id} agentId={agent.id} />;
  }
  if (!conversationId) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-text-muted">
        {t("agents.openAChannelTo")}
      </div>
    );
  }
  if (!runtimeState) {
    return <AgentActivitySkeleton />;
  }
  // The activity endpoint requires participation; absence is not a network error.
  if (!runtimeState.participations.some((item) => item.conversation_id === conversationId)) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-xs text-text-muted">
        {t("agents.notInChannel", { name: agent.display_name || agent.name })}
      </div>
    );
  }
  return (
    <AgentActivityTimeline
      key={conversationId}
      conversationId={conversationId}
      agentId={agent.id}
    />
  );
}

/** Event that redirects an ALREADY-mounted docked agent panel to a section.
 *  The fresh-open / different-agent cases remount and read the section from
 *  localStorage on mount; this event only covers "the panel already sits on
 *  this agent but another tab". Carries `agentId` so a panel showing a
 *  different agent ignores it. */
const AGENT_SIDE_SECTION_FOCUS_EVENT = "ateam:agent-side-section-focus";

interface AgentSideSectionFocusDetail {
  agentId: string;
  section: AgentSideSection;
}

/**
 * Open-intent for the docked agent panel's section. Persists the choice as the
 * SoT — so the next reopen honors it too, keeping the sticky section in sync
 * with an explicit jump (cross-panel contract, #task:1539) — AND signals any
 * already-mounted panel for `agentId` to switch reactively. Call it right
 * before `openAgentPanel(agentId)` when a caller must land on a specific tab
 * (e.g. the Activity bubble → Activity), regardless of the last-used tab.
 */
export function focusAgentSideSection(agentId: string, section: AgentSideSection): void {
  try {
    localStorage.setItem(SIDE_SECTION_STORAGE_KEY, section);
  } catch {
    /* private mode / quota — the reactive event still fires */
  }
  window.dispatchEvent(
    new CustomEvent<AgentSideSectionFocusDetail>(AGENT_SIDE_SECTION_FOCUS_EVENT, {
      detail: { agentId, section },
    }),
  );
}
