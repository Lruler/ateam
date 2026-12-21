import {
  resolveAttachmentLabels,
  type AgentDto,
  type AttachmentSnapshot,
  type MemberDto,
} from "@ateam/shared";

export function handoffCandidates(
  agents: readonly AgentDto[],
  viewer: string | null,
  peerId: string | null,
) {
  return agents.filter(
    (agent) =>
      viewer &&
      agent.created_by_user_id === viewer &&
      agent.materialization_status === "active" &&
      !agent.deletion_started_at &&
      agent.id !== peerId,
  );
}

export function isPrivateRecipient(members: MemberDto[], viewer: string, agent: string) {
  return (
    members.length === 2 &&
    members.some((m) => m.kind === "agent" && m.agent_id === agent) &&
    members.some((m) => m.kind === "human" && m.user_id === viewer)
  );
}

export function handoffContent(original: string, includeOriginal: boolean, note: string) {
  return [note.trim(), includeOriginal ? original.trim() : ""].filter(Boolean).join("\n\n");
}

// Resolve ordinals before filtering. References such as "Image #2" in the
// confirmed text must still identify that image when #1 is not shared.
export function handoffAttachments(
  attachments: readonly AttachmentSnapshot[],
  selected: ReadonlySet<string>,
) {
  const labels = resolveAttachmentLabels(attachments);
  return attachments.flatMap((attachment, index) =>
    selected.has(attachment.id) ? [{ attachment, label: labels[index]! }] : [],
  );
}
