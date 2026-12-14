import type { MessageJumpTarget } from "@/features/channels/use-message-jump-controller";
import { routes } from "@/router";
import type { WorkFile } from "./team-work-model";

export function openEvidenceSource(
  record: Pick<WorkFile, "source_kind" | "channel_id" | "source_message">,
  projectId: string,
  onJump: (target: MessageJumpTarget) => boolean,
  go: (path: string) => void,
): boolean {
  const direct = record.source_kind === "direct_pair";
  if (record.source_message) {
    // Keep the exact message available for retry when its placement isn't known yet.
    return onJump({
      ...(direct ? {} : { workspaceId: projectId }),
      channelId: record.channel_id,
      messageId: record.source_message.message_id,
      threadRootId: record.source_message.thread_root_id,
    });
  }
  go(
    direct
      ? routes.chatDirect(record.channel_id)
      : routes.chatChannel(projectId, record.channel_id),
  );
  return true;
}
