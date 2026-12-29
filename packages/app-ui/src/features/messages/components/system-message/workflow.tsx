import { useState } from "react";
import { Dialog, DialogHeader, DialogTitle, DialogContent } from "@/components/ui/dialog";
import { useNav } from "@/router";
import { t } from "@/lib/i18n";
import { LeadCollaborationGraph } from "@/features/tasks/message-delegation/lead-collaboration-graph";
import {
  useLeadCollaboration,
  useLeadCollaborationEvents,
} from "@/features/tasks/message-delegation/use-lead-collaboration";
import { useAgents } from "@/features/agents/hooks/hooks";
import { useAgentAvatarObjectUrls } from "@/features/agents/hooks/avatar-hooks";
import type { RendererProps } from "./shared";

type Props = Pick<RendererProps, "message">;
function Tree({ message, close }: Props & { close: () => void }) {
  const nav = useNav();
  const query = useLeadCollaboration(message.conversation_id, message.id);
  useLeadCollaborationEvents(message.conversation_id, message.id);
  const agents = useAgents().data ?? [];
  const avatars = useAgentAvatarObjectUrls(agents);
  if (query.isError) return <p role="alert">{t("teamWork.readFailure")}</p>;
  if (!query.data) return <p role="status">{t("common.loading")}</p>;
  return (
    <LeadCollaborationGraph
      snapshot={query.data}
      lead={undefined}
      members={new Map(agents.map((a) => [a.id, a]))}
      avatars={avatars}
      requester={
        message.metadata?.subtype === "schedule_fire"
          ? t("teamWork.rules")
          : query.data.assignments[0]?.assigner_name
      }
      openTask={(id) => {
        close();
        nav.openTask(id);
      }}
    />
  );
}
export function WorkflowLink({ message }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="text-accent text-xs focus-outline"
        onClick={() => setOpen(true)}
      >
        {t("conversationShell.leadGraphView")} ↗
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="cw-delegation" aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>{t("conversationShell.leadGraphView")}</DialogTitle>
            </DialogHeader>
            <Tree message={message} close={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
export function WorkflowStartRow({ message }: RendererProps) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm py-2">
      <span className="text-accent" aria-hidden>
        ✦
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere" dir="auto">
        {message.content}
      </span>
      <WorkflowLink message={message} />
    </div>
  );
}
