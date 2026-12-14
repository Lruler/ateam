export class BridgeFailure extends Error {
  constructor(code, retryable = false) {
    super(code);
    this.code = code;
    this.retryable = retryable;
  }
}

export function ateamClient(origin, request = fetch) {
  async function api(actor, path, body, expectedConflict) {
    let response;
    try {
      response = await request(origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: 'Bearer ' + actor.token,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new BridgeFailure('ateam_connection_failed', true);
    }
    if (response.status === 401) {
      throw new BridgeFailure('ateam_session_required', true);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new BridgeFailure('ateam_temporarily_unavailable', true);
    }
    if (!response.ok && !(response.status === 409 && expectedConflict)) {
      throw new BridgeFailure('ateam_http_' + response.status);
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new BridgeFailure('ateam_invalid_response', true);
    }
    if (!response.ok && data?.code !== expectedConflict) throw new BridgeFailure('ateam_conflict');
    return data;
  }

  async function sendMessage(actor, binding, input) {
    const ack = await api(actor, '/api/channels/' + binding.channelId + '/messages', input);
    if (typeof ack?.message?.id !== 'string')
      throw new BridgeFailure('ateam_missing_message_id', true);
    if (ack.unresolved_references?.length) throw new BridgeFailure('ateam_unresolved_recipient');
    return ack.message;
  }

  return {
    async assertCompatible(actor) {
      await assertActor(actor);
      try {
        // The empty body cannot satisfy either create endpoint or cause a write.
        await api(actor, '/api/tasks/from-message', {});
      } catch (error) {
        if (
          error instanceof BridgeFailure &&
          ['ateam_http_400', 'ateam_http_422'].includes(error.code)
        )
          return;
        throw error;
      }
      throw new BridgeFailure('ateam_unexpected_create_admission');
    },
    async authorize(actor, binding) {
      await assertActor(actor);
      if (binding.workspaceId === null) {
        // An Agent-level binding may only talk through the viewer's own direct pair.
        const pairs = await api(actor, '/api/direct-pairs');
        const pair = pairs?.direct_pairs?.find(
          (item) => item.conversation_id === binding.channelId,
        );
        if (
          pair?.counterpart?.status !== 'active' ||
          pair.counterpart.kind !== 'agent' ||
          pair.counterpart.id !== binding.coordinatorId ||
          pair.read_only !== false
        ) {
          throw new BridgeFailure('ateam_direct_pair_required');
        }
        return;
      }
      const workspaces = await api(actor, '/api/workspaces/' + binding.workspaceId + '/channels');
      if (
        !workspaces?.channels?.some(
          (channel) =>
            channel.id === binding.channelId &&
            channel.is_member === true &&
            channel.closed_at == null &&
            channel.archived_at == null,
        )
      ) {
        throw new BridgeFailure('ateam_channel_membership_required');
      }
    },
    async send(actor, binding, input) {
      return (await sendMessage(actor, binding, input)).id;
    },
    async sendAnswerPrompt(actor, binding, input) {
      const message = await sendMessage(actor, binding, input);
      if (
        !Number.isSafeInteger(message.seq) ||
        message.seq < 1 ||
        message.conversation_id !== binding.channelId ||
        message.thread_root_id !== (input.reply_to_message_id ?? null)
      )
        throw new BridgeFailure('ateam_answer_dispatch_mismatch');
      return { id: message.id, seq: message.seq };
    },
    async threadMessages(actor, binding, rootId, afterSeq) {
      const query = new URLSearchParams({
        after_seq: String(afterSeq),
        limit: '100',
      });
      if (rootId !== null) query.set('thread_root_id', rootId);
      const page = await api(actor, '/api/channels/' + binding.channelId + '/messages?' + query);
      if (
        !Array.isArray(page?.messages) ||
        typeof page.has_more_after !== 'boolean' ||
        !page.messages.every((m) => Number.isSafeInteger(m?.seq) && m.seq > afterSeq)
      )
        throw new BridgeFailure('ateam_invalid_message_window', true);
      return page;
    },
    async createTask(actor, binding, input) {
      const result = await api(
        actor,
        '/api/tasks/from-message',
        {
          ...input,
          conversation_id: binding.channelId,
        },
        'source_conflict',
      );
      const task = result?.success ? result.task : result?.existing_task;
      if (typeof task?.id !== 'string') throw new BridgeFailure('ateam_missing_task_id', true);
      return task.id;
    },
    async task(actor, taskId) {
      const result = await api(actor, '/api/tasks/' + encodeURIComponent(taskId));
      if (result?.task?.id !== taskId) {
        throw new BridgeFailure('ateam_task_unavailable');
      }
      return result.task;
    },
    async coordinator(actor, binding) {
      const roster = await api(actor, '/api/conversations/' + binding.channelId + '/members');
      const member = roster?.members?.find(
        (item) => item.kind === 'agent' && item.agent_id === binding.coordinatorId,
      );
      if (typeof member?.name === 'string' && member.name) return member.name;
      // A direct pair keeps its participants on the conversation row, so the roster is empty.
      if (binding.workspaceId === null) {
        const result = await api(actor, '/api/agents/' + encodeURIComponent(binding.coordinatorId));
        const handle = result?.agent?.id === binding.coordinatorId ? result.agent.name : undefined;
        if (typeof handle === 'string' && handle) return handle;
      }
      throw new BridgeFailure('ateam_coordinator_not_in_channel');
    },
  };

  async function assertActor(actor) {
    const viewer = await api(actor, '/api/me');
    if (viewer?.id !== actor.userId) throw new BridgeFailure('ateam_actor_mismatch');
  }
}
