import type { DirectPairListItem } from "@ateam/shared";
import { presentCounterpart } from "@/features/direct-pairs/counterpart-presentation";
import type { ChannelOption } from "../components/task-filter-bar";
import type { TaskFilters } from "./task-filters";

export type TaskDestination =
  | ChannelOption
  | {
      id: string;
      group: "direct";
      workspaceId: null;
      label: string;
      sublabel: string;
    };

export function creationTarget(
  filters: TaskFilters,
  channels: ChannelOption[],
  pairs: readonly DirectPairListItem[],
  privateLabel: string,
) {
  const { container, workspaceId, channelId } = filters;
  const channelOptions: TaskDestination[] = [];
  if (!workspaceId && (!container || container === "direct_messages")) {
    for (const pair of pairs) {
      const peer = presentCounterpart(pair.counterpart);
      if (!pair.read_only && !peer.isDeleted)
        channelOptions.push({
          id: pair.conversation_id,
          group: "direct",
          workspaceId: null,
          label: peer.label,
          sublabel: privateLabel,
        });
    }
  }
  channelOptions.push(
    ...channels.filter(
      (c) =>
        (!workspaceId || workspaceId === c.workspaceId) && (!container || container === c.group),
    ),
  );
  return {
    kind: "pick" as const,
    channelOptions,
    defaultChannelId: channelOptions.some((c) => c.id === channelId) ? channelId : null,
  };
}
