import { addressableId, parseDeliveryTargetInput, type DeliveryTarget } from '@silverhand/shared';
import { extractMessageReferences } from '@silverhand/shared/reference-markdown';
import type { RuntimeDelivery } from '../../protocol.js';

interface DirectedReply {
  readonly target: DeliveryTarget;
  readonly sourceMessageId: string;
  readonly acceptsChannelSupplements: boolean;
}

export interface PendingChannelReply extends DirectedReply {
  admitted: boolean;
  /** Write-success batches use this identity to detect a newer inbox admission. */
  writeBatch?: readonly number[];
  completed: boolean;
  sendsInFlight: number;
  mayHavePosted: boolean;
  /** A stale refusal from an explicit send initiated during this reply. */
  staleEventId?: string;
  /** Undefined until the terminal frame; null if it carried no answer. */
  finalAnswer?: string | null;
}

export interface ChannelReplyTurn {
  readonly inputUuids: Set<string>;
  readonly initialInputUuid: string;
  latestInputUuid: string;
  reply: PendingChannelReply | null;
}

export function directedReplyForDelivery(
  conversationId: string,
  agentName: string,
  deliveries: readonly RuntimeDelivery[],
): DirectedReply | null {
  const presentation = deliveries[0]?.presentation;
  if (deliveries.length !== 1 || presentation?.instruction !== 'user_for_recipient') {
    return null;
  }
  const bodyStart = presentation.body.indexOf('\n');
  if (bodyStart < 0) return null;
  const header =
    /^\[msg_id=(\S+) sender=\S+ type=human target=(\S+) time=[^\s\]]+(?: task=#\d+ status=[a-z_]+)?\]$/u.exec(
      presentation.body.slice(0, bodyStart),
    );
  const sourceMessageId = header?.[1] ? addressableId(header[1]) : null;
  const origin = header?.[2] ? parseDeliveryTargetInput(header[2]) : null;
  const id = addressableId(conversationId);
  if (
    !sourceMessageId ||
    !origin ||
    !id ||
    (origin.kind === 'stream' && origin.stream.conversationId !== id)
  ) {
    return null;
  }
  // A private chat identifies its recipient. In a channel, user_for_recipient
  // also covers broadcasts, so require a mention in the message itself.
  if (origin.kind !== 'direct_pair_shorthand') {
    const content = presentation.body
      .slice(bodyStart + 1)
      .split(/\n\n\[\d+ attachments? — the label \(/u, 1)[0]!;
    if (
      !extractMessageReferences(content).some(
        (ref) => ref.kind === 'agent' && ref.handle === agentName,
      )
    ) {
      return null;
    }
  }
  return {
    sourceMessageId,
    acceptsChannelSupplements: origin.kind !== 'direct_pair_shorthand',
    target: {
      conversationId: id,
      threadRootId: origin.kind === 'stream' ? origin.stream.threadRootId : origin.threadRootId,
    },
  };
}

export function preservesChannelReply(
  reply: PendingChannelReply,
  conversationId: string,
  deliveries: readonly RuntimeDelivery[],
): boolean {
  if (
    !reply.acceptsChannelSupplements ||
    reply.finalAnswer !== undefined ||
    conversationId !== reply.target.conversationId ||
    deliveries.length === 0
  ) {
    return false;
  }
  return deliveries.every(({ presentation, task_request }) => {
    if (presentation.instruction !== 'other' || task_request) return false;
    const bodyStart = presentation.body.indexOf('\n');
    if (bodyStart < 0) return false;
    const header =
      /^\[msg_id=\S+ sender=\S+ type=agent(?: computer=\S+)? target=(\S+) time=[^\s\]]+\]$/u.exec(
        presentation.body.slice(0, bodyStart),
      );
    const origin = header?.[1] ? parseDeliveryTargetInput(header[1]) : null;
    if (!origin || origin.kind === 'direct_pair_shorthand') return false;
    if (origin.kind === 'stream') {
      return (
        origin.stream.conversationId === reply.target.conversationId &&
        origin.stream.threadRootId === reply.target.threadRootId
      );
    }
    return origin.threadRootId === reply.target.threadRootId;
  });
}
