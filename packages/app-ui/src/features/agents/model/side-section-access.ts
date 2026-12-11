export type AgentSideSection = "activity" | "profile" | "schedules" | "settings";

export function visibleAgentSideSections(canViewFiles: boolean, canManageSchedules: boolean) {
  const sections: AgentSideSection[] = ["activity", "profile"];
  if (canManageSchedules) sections.push("schedules");
  if (canViewFiles) sections.push("settings");
  return sections;
}

export function normalizeAgentSideSection(stored: string | null): AgentSideSection {
  if (stored === "workspace" || stored === "mcp" || stored === "settings") return "settings";
  if (stored === "profile" || stored === "schedules") return stored;
  return "activity";
}

export function resolveAgentSideSection(
  selected: AgentSideSection,
  visible: readonly AgentSideSection[],
): AgentSideSection {
  return visible.includes(selected) ? selected : "activity";
}
