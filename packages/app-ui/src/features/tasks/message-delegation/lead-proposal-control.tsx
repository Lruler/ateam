import { useRef, useState } from "react";
import type { AgentDto, MessageDto } from "@ateam/shared";
import { useSendMessage } from "@/features/channels/send-message";
import { createLogicalSend, type LogicalSend } from "@/features/channels/logical-send";
import { useThreadCluster } from "@/features/channels/message-window";
import { isCommittedMessage } from "@/features/channels/pending-message";
import { getCurrentUserId } from "@/features/session/current-user";
import { localeTag, t } from "@/lib/i18n";
import { leadPrompt, proposalKey, readLeadDraft } from "./lead-proposal";
import type { DelegationLine } from "./draft";

/** Planning is an ordinary, visible thread reply. Receiving a plan never writes tasks. */
export function LeadProposalControl({
  source,
  agents,
  eligible,
  apply,
}: {
  source: MessageDto;
  agents: AgentDto[];
  eligible: Set<string>;
  apply: (draft: DelegationLine[]) => void;
}) {
  const [leadId, setLead] = useState("");
  const lead = agents.find((a) => a.id === leadId);
  const root = source.thread_root_id ?? source.id;
  const send = useSendMessage(source.conversation_id, root);
  const attempt = useRef<LogicalSend | null>(null);
  const thread = useThreadCluster(lead ? source.conversation_id : null, lead ? root : null);
  const messages = thread.data.filter(isCommittedMessage);
  const req = lead
    ? messages
        .filter(
          (m) =>
            m.from_kind === "user" &&
            m.from_user_id === getCurrentUserId() &&
            m.thread_root_id === root &&
            m.conversation_id === source.conversation_id &&
            m.client_message_id &&
            m.content.includes(
              JSON.stringify(proposalKey(source.id, lead.id, m.client_message_id)),
            ),
        )
        .sort((a, b) => b.seq - a.seq)[0]
    : null;
  const ref =
    lead && req?.client_message_id ? proposalKey(source.id, lead.id, req.client_message_id) : null;
  const replies =
    req && ref && lead
      ? messages
          .filter(
            (m) =>
              m.seq > req.seq &&
              m.from_kind === "agent" &&
              m.from_agent_id === lead.id &&
              m.thread_root_id === root,
          )
          .sort((a, b) => b.seq - a.seq)
      : [];
  const proposal =
    lead && req && ref
      ? replies
          .map((m) =>
            readLeadDraft(
              m,
              { lead: lead.id, channel: source.conversation_id, root, ref, seq: req.seq },
              eligible,
            ),
          )
          .find(Boolean)
      : null;
  const [rejected, setRejected] = useState(false);
  return (
    <section className="cw-lead">
      <label>
        {t("conversationShell.leadLabel")}
        <select
          disabled={send.isPending}
          value={leadId}
          onChange={(e) => {
            setLead(e.target.value);
            attempt.current = null;
            send.reset();
            setRejected(false);
          }}
        >
          <option value="">{t("conversationShell.manualPlan")}</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.display_name || a.name}
            </option>
          ))}
        </select>
      </label>
      {lead && (
        <>
          {!proposal && (
            <button
              type="button"
              disabled={send.isPending || thread.isPending || thread.isError || !eligible.size}
              onClick={async () => {
                if (
                  (send.isSuccess || req?.client_message_id === attempt.current?.id) &&
                  attempt.current
                )
                  attempt.current = null;
                attempt.current ??= createLogicalSend(source.conversation_id, root);
                const logical = attempt.current;
                try {
                  const ack = await send.mutateAsync({
                    content: leadPrompt(
                      localeTag,
                      source,
                      lead,
                      agents.filter((a) => eligible.has(a.id)),
                      logical.id,
                    ),
                    logicalSend: logical,
                  });
                  setRejected(
                    "unresolved_references" in ack && (ack.unresolved_references?.length ?? 0) > 0,
                  );
                } catch {
                  /* surfaced below; the same logical id is reusable */
                }
              }}
            >
              {t(
                req || send.isSuccess
                  ? "conversationShell.askLeadAgain"
                  : "conversationShell.askLead",
              )}
            </button>
          )}
          {(send.isError || thread.isError) && (
            <small role="alert">{t("conversationShell.leadReadError")}</small>
          )}
          {rejected ? (
            <small role="alert">{t("conversationShell.leadUnreachable")}</small>
          ) : (
            (req || send.isSuccess) &&
            !proposal && (
              <small role="status">
                {t(
                  replies.length
                    ? "conversationShell.leadNoDraft"
                    : "conversationShell.leadWaiting",
                )}
              </small>
            )
          )}
          {proposal && (
            <>
              <ul>
                {proposal.map((line) => (
                  <li key={line.step_id ?? line.agent_id}>
                    <b>
                      {agents.find((x) => x.id === line.agent_id)?.display_name ||
                        agents.find((x) => x.id === line.agent_id)?.name}
                    </b>{" "}
                    · {line.title}
                  </li>
                ))}
              </ul>
              <button type="button" onClick={() => apply(proposal)}>
                {t("conversationShell.applyLead")}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
