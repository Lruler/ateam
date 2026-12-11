export function agentSpaceRecognitionName(
  workspaceName: string,
  agent: { display_name?: string | null; name?: string | null } | undefined,
): string {
  return agent?.display_name?.trim() || agent?.name || workspaceName;
}

export function agentHomeConversationTitle(
  workspaceName: string,
  channelTitle: string,
  agent: { display_name?: string | null; name?: string | null } | undefined,
): string {
  const name = agentSpaceRecognitionName(workspaceName, agent);
  return channelTitle === "Onboarding" || channelTitle === `dm-${agent?.name ?? workspaceName}`
    ? name
    : `${name} · ${channelTitle}`;
}
