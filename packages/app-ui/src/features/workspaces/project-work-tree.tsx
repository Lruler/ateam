import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import { LeadCollaborationGraph } from "@/features/tasks/message-delegation/lead-collaboration-graph";
import {
  useLeadCollaboration,
  useLeadCollaborationEvents,
} from "@/features/tasks/message-delegation/use-lead-collaboration";
import { t } from "@/lib/i18n";
import { useWorkspaceMemberLists } from "./hooks";
import type { ProjectDelivery } from "./delivery-types";

type Props = {
  project: string;
  item: Pick<ProjectDelivery, "channel_id" | "lead_agent_id">;
  source: string;
  jump: (message?: string) => void;
  openTask: (id: string) => void;
};

// The project list supplies only the source coordinates. Read live assignments,
// assignees and report versions through exactly the same gate as the channel.
export function ProjectWorkTree({ project, item, source, jump, openTask }: Props) {
  const query = useLeadCollaboration(item.channel_id, source);
  useLeadCollaborationEvents(item.channel_id, source);
  const roster = useWorkspaceMemberLists(project);
  const agents = roster.data?.agents ?? [];
  const members = new Map(agents.map((a) => [a.id, a]));
  const avatars = useAgentAvatarObjectUrls(agents);
  if (query.isPending) return <p role="status">{t("common.loading")}</p>;
  if (query.isError || !query.data.assignments.length)
    return (
      <p role="status">
        {t("conversationShell.workNoSource")}{" "}
        <button onClick={() => void query.refetch()}>{t("common.retry")}</button>
      </p>
    );
  return (
    <LeadCollaborationGraph
      snapshot={query.data}
      lead={item.lead_agent_id ? members.get(item.lead_agent_id) : undefined}
      members={members}
      avatars={avatars}
      openThread={jump}
      openTask={openTask}
    />
  );
}
