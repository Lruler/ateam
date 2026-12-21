import { useMemo } from "react";
import { capabilityAgents } from "../model/composer-abilities";
import { isGeneratedAgentHandle } from "../model/composer-mentions";
import type { AgentDto } from "@ateam/shared";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useUserAvatarObjectUrls } from "@/features/users/avatar-hooks";
import {
  useChannelsAcrossWorkspaces,
  useChannelsForWorkspace,
  useWorkspaceMemberLists,
  useWorkspaces,
  type WorkspaceHumanMember,
} from "@/features/workspaces/hooks";
import { composerAudience, type ComposerDirectory } from "@/features/conversations/pane-mode";
import { useConversationMembers } from "@/features/conversations/use-conversation-members";
import {
  isBackendUnreachable,
  isRegistrationRequired,
  isUpdateRequired,
  useViewerUser,
} from "@/features/session/hooks";
import {
  EMPTY_PICKER,
  buildMentionHumans,
  buildShorthandResolver,
  privateMentions,
  channelSourceStatusOf,
  filterChannels,
  selectMentionCandidates,
  viewerChannelPickerResult,
  type ComposerChannelSource,
  type ComposerMentionResolver,
  type ComposerMentionSource,
  type HumanMentionCandidate,
} from "../model/composer-picker";

// Stable empties keep the source memos from re-firing while a query loads.
const EMPTY_AGENTS: AgentDto[] = [];
const EMPTY_HUMANS: WorkspaceHumanMember[] = [];

export interface ComposerDirectorySources {
  abilityAgents: readonly AgentDto[];
  legacyAgentLabels: ReadonlyMap<string, string>;
  /** Read by the picker, the send-time shorthand rewrite and its settle gate,
   *  so a candidate the picker offers is exactly one the send path resolves. */
  mentionSource: ComposerMentionSource;
  channelSource: ComposerChannelSource;
  /** Settles the arm's `@` authority; null when it cannot be had (a failed
   *  refetch, or the withheld arm, which has no source). */
  refetchMentionResolver: () => Promise<ComposerMentionResolver | null>;
  agentAvatarUrls: Map<string, string | null>;
  humanAvatarUrls: Map<string, string | null>;
}

/**
 * The `@` and `#` candidate sources for one composer, by directory arm. Each
 * arm's queries are `enabled`-gated on the arm, so the other arms start none
 * and leak no candidates; while a query loads, its arm fails closed to empty,
 * never to a global directory.
 */
export function useComposerDirectory(
  directory: ComposerDirectory,
  conversationId: string,
): ComposerDirectorySources {
  const privateChat = composerAudience(directory).kind === "private";
  const isWorkspaceArm = directory.kind === "workspace";
  const isViewerArm = directory.kind === "viewer";
  const counterpartAgent = directory.kind === "viewer" ? directory.counterpartAgent : null;
  const armWorkspaceId = directory.kind === "workspace" ? directory.workspaceId : null;
  const armWorkspaceName = directory.kind === "workspace" ? directory.workspaceName : null;
  const armHasChannelNamespace =
    directory.kind === "workspace" ? directory.hasChannelNamespace : false;

  const memberLists = useWorkspaceMemberLists(armWorkspaceId);
  const agents = memberLists.data?.agents ?? EMPTY_AGENTS;
  const workspaceHumans = memberLists.data?.humans ?? EMPTY_HUMANS;
  const conversationMembers = useConversationMembers(isWorkspaceArm ? conversationId : null);
  const { data: workspaceChannels = [], status: workspaceChannelsStatus } = useChannelsForWorkspace(
    armWorkspaceId,
    // A channel namespace only exists for a resolved workspace placement.
    armHasChannelNamespace,
  );

  // Only the current agent's tools are eligible in a direct chat.
  const ownedAgentsQuery = useAgents({ scope: "owned", enabled: isViewerArm });
  const ownedAgents = ownedAgentsQuery.data ?? EMPTY_AGENTS;
  const workspacesQuery = useWorkspaces({ enabled: isViewerArm });
  const viewerWorkspaceIds = useMemo(
    () => (isViewerArm ? (workspacesQuery.data ?? []).map((w) => w.id) : []),
    [isViewerArm, workspacesQuery.data],
  );
  const viewerChannelSlices = useChannelsAcrossWorkspaces(viewerWorkspaceIds);

  const viewerQuery = useViewerUser();

  const viewerId =
    viewerQuery.data &&
    !isRegistrationRequired(viewerQuery.data) &&
    !isBackendUnreachable(viewerQuery.data) &&
    !isUpdateRequired(viewerQuery.data)
      ? viewerQuery.data.id
      : null;
  const legacyAgentLabels = useMemo(() => {
    const names = new Map<string, string>();
    const scopedAgents = isWorkspaceArm && !privateChat ? agents : EMPTY_AGENTS;
    for (const agent of scopedAgents) {
      const label = agent.display_name?.trim();
      if (label && label !== agent.name && isGeneratedAgentHandle(agent.name))
        names.set(agent.name, label);
    }
    return names;
  }, [agents, isWorkspaceArm, privateChat]);
  // Cross-workspace channel candidates name their own workspace.
  const workspaceNameById = useMemo(() => {
    const names = new Map<string, string>();
    for (const workspace of workspacesQuery.data ?? []) {
      names.set(workspace.id, workspace.name);
    }
    return names;
  }, [workspacesQuery.data]);
  const rosterResolved = conversationMembers.status === "resolved";
  const { agentMemberIds, humanMemberIds } = useMemo(() => {
    const agentIds = new Set<string>();
    const humanIds = new Set<string>();
    if (conversationMembers.status === "resolved") {
      for (const member of conversationMembers.members) {
        if (member.kind === "agent") {
          agentIds.add(member.agent_id);
        } else if (member.kind === "human") {
          humanIds.add(member.user_id);
        }
      }
    }
    return { agentMemberIds: agentIds, humanMemberIds: humanIds };
  }, [conversationMembers.status, conversationMembers.members]);
  // Avatars warm before a row renders; prefetch is not gated on the roster.
  const mentionHumans = useMemo<HumanMentionCandidate[]>(
    () => buildMentionHumans(workspaceHumans, viewerId),
    [workspaceHumans, viewerId],
  );
  const avatarAgents = useMemo(
    () => (isViewerArm ? (counterpartAgent ? [counterpartAgent] : []) : agents),
    [isViewerArm, counterpartAgent, agents],
  );
  const agentAvatarUrls = useAgentAvatarObjectUrls(avatarAgents);
  const humanAvatarUrls = useUserAvatarObjectUrls(mentionHumans);

  const mentionSource = useMemo<ComposerMentionSource>(() => {
    switch (directory.kind) {
      case "workspace":
        if (privateChat) return privateMentions;
        return {
          sourceKnown: memberLists.data !== undefined,
          select: (query) =>
            selectMentionCandidates(
              memberLists.data,
              rosterResolved,
              agentMemberIds,
              humanMemberIds,
              viewerId,
              query,
            ),
          resolveShorthand: buildShorthandResolver(agents, workspaceHumans),
        };
      case "viewer":
        return privateMentions;
      case "withheld":
        return {
          sourceKnown: false,
          select: () => EMPTY_PICKER,
          resolveShorthand: () => null,
        };
    }
  }, [
    directory.kind,
    memberLists.data,
    rosterResolved,
    agentMemberIds,
    humanMemberIds,
    viewerId,
    agents,
    workspaceHumans,
    privateChat,
  ]);
  const channelSource = useMemo<ComposerChannelSource>(() => {
    switch (directory.kind) {
      case "workspace":
        return {
          offersChannels: armHasChannelNamespace,
          select: (query) => ({
            ...filterChannels(workspaceChannels, armWorkspaceName, query),
            status: channelSourceStatusOf(workspaceChannelsStatus),
          }),
        };
      case "viewer":
        return {
          offersChannels: true,
          select: (query) =>
            viewerChannelPickerResult(
              viewerChannelSlices,
              workspacesQuery.status,
              workspaceNameById,
              query,
            ),
        };
      case "withheld":
        return { offersChannels: false, select: () => ({ ...EMPTY_PICKER, status: "complete" }) };
    }
  }, [
    directory.kind,
    armHasChannelNamespace,
    armWorkspaceName,
    workspaceChannels,
    workspaceChannelsStatus,
    viewerChannelSlices,
    workspacesQuery.status,
    workspaceNameById,
  ]);

  async function refetchMentionResolver(): Promise<ComposerMentionResolver | null> {
    if (privateChat) return privateMentions.resolveShorthand;
    if (directory.kind === "workspace") {
      const roster = (await memberLists.refetch()).data;
      return roster ? buildShorthandResolver(roster.agents, roster.humans) : null;
    }
    return null;
  }

  const abilityAgents = useMemo(() => {
    if (isViewerArm && ownedAgentsQuery.isSuccess && counterpartAgent)
      return capabilityAgents(ownedAgents, viewerId, new Set([counterpartAgent.id]));
    if (isWorkspaceArm && memberLists.isSuccess && rosterResolved && !conversationMembers.readError)
      return capabilityAgents(agents, viewerId, agentMemberIds);
    return [];
  }, [
    viewerId,
    isViewerArm,
    ownedAgentsQuery.isSuccess,
    counterpartAgent,
    ownedAgents,
    isWorkspaceArm,
    memberLists.isSuccess,
    rosterResolved,
    conversationMembers.readError,
    agents,
    agentMemberIds,
  ]);
  return {
    abilityAgents,
    legacyAgentLabels,
    mentionSource,
    channelSource,
    refetchMentionResolver,
    agentAvatarUrls,
    humanAvatarUrls,
  };
}
