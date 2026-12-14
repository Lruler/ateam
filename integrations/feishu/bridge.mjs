import { createHash } from 'node:crypto';
import { BridgeFailure } from './ateam-client.mjs';

const messageIdPattern = /^om_[0-9a-z_-]{1,125}$/i;
const chatIdPattern = /^oc_[0-9a-z_-]{1,125}$/i;
const maxTextLength = 3500;
// Leave room for the 30-second CLI request timeout within Feishu's one-hour reply deduplication window.
const answerRetryWindow = 60 * 60_000 - 30_000;

function pollDelay(now, since, ceiling = 300_000) {
  return Math.min(ceiling, Math.max(5000, Math.floor((now - since) / 12)));
}

function answerPollDelay(answer, now) {
  const since = answer.firstAttemptAt ?? answer.createdAt;
  return pollDelay(now, since, answer.firstAttemptAt === null ? 300_000 : 60_000);
}

function checkAnswerRetryWindow(answer, now) {
  if (
    answer.firstAttemptAt !== null &&
    (now < answer.firstAttemptAt || now - answer.firstAttemptAt >= answerRetryWindow)
  ) {
    throw new BridgeFailure('feishu_answer_ack_unknown');
  }
}

function keyFor(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function requestId(...parts) {
  const hex = keyFor(...parts);
  // Ateam's client_message_id contract uses the UUIDv4 version and variant.
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

function bindingKey(config, chatId, binding) {
  return keyFor(
    config.tenantKey,
    config.appId,
    config.ateamOriginFile ?? config.ateamOrigin,
    chatId,
    binding.workspaceId,
    binding.channelId,
    binding.coordinatorId,
  );
}

function quotedReplyStreamKey(source, threadRootId) {
  return keyFor('feishu.answer.stream', source.bindingKey, threadRootId);
}

function textFromMessage(message, botOpenId, requireMention) {
  if (typeof message.content !== 'string' || message.content.length > 24_000) return null;
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  const byKey = new Map(
    mentions
      .filter((mention) => typeof mention?.key === 'string' && /^@_user_\d+$/.test(mention.key))
      .map((mention) => [mention.key, mention]),
  );
  try {
    const payload = JSON.parse(message.content);
    if (typeof payload?.text !== 'string') return null;
    let mentionsBot = false;
    const text = payload.text
      .replace(/@_user_\d+/g, (key) => {
        const mention = byKey.get(key);
        if (mention?.id?.open_id === botOpenId) {
          mentionsBot = true;
          return '';
        }
        return typeof mention?.name === 'string' ? '@' + mention.name : key;
      })
      .trim();
    return (!requireMention || mentionsBot) && text && text.length <= maxTextLength ? text : null;
  } catch {
    return null;
  }
}

function literalMessage(text) {
  // An indented Markdown block preserves forwarded text without creating Ateam mentions.
  return (
    '来自飞书\n\n' +
    text
      .split(/\r?\n/)
      .map((line) => '    ' + line)
      .join('\n')
  );
}

function topicRecord(event, messageId, taskId) {
  return {
    key: event.topicKey,
    bindingKey: event.bindingKey,
    chatId: event.chatId,
    chatType: event.chatType,
    rootId: event.rootId,
    openId: event.openId,
    userId: event.userId,
    originKey: event.key,
    messageId,
    taskId,
    ready: false,
    noticeCount: 0,
  };
}

function publicAnswer(message, key, binding, topic, promptId) {
  if (
    message.conversation_id !== binding.channelId ||
    message.thread_root_id !== (binding.workspaceId === null ? null : topic.messageId) ||
    message.from_kind !== 'agent' ||
    message.from_agent_id !== binding.coordinatorId ||
    typeof message.content !== 'string'
  )
    return null;
  if (promptId) {
    // The backend resolves and validates quotes in the addressed stream.
    return message.metadata?.quote?.message_id === promptId && message.content.trim()
      ? message.content
      : null;
  }
  // Work queued by older connectors still expects its original marker.
  const lines = message.content.trim().split(/\r?\n/);
  if (lines.shift() !== '[飞书回复 ' + key + ']' || lines.pop() !== '[/飞书回复]') return null;
  const text = lines.join('\n').trim();
  if (!text || text.length > maxTextLength) return null;
  return text;
}

function bindingFor(config, chatId, chatType) {
  if (chatType === 'p2p') {
    // Personal events require their own chat id and can only enter an Agent's direct pair.
    return chatIdPattern.test(chatId ?? '') && !config.groups.has(chatId)
      ? config.personalChat
      : undefined;
  }
  if (chatType === undefined || chatType === 'group') return config.groups.get(chatId);
}

function currentBinding(config, item) {
  const binding = bindingFor(config, item.chatId, item.chatType);
  const actor = config.actors.get(item.openId);
  if (
    !binding ||
    !actor ||
    actor.userId !== item.userId ||
    bindingKey(config, item.chatId, binding) !== item.bindingKey
  ) {
    throw new BridgeFailure('binding_revoked');
  }
  return { binding, actor };
}

function taskLink(config, binding, task) {
  if (config.taskLinkOrigin) {
    return (
      config.taskLinkOrigin +
      '/#/chat/w/' +
      encodeURIComponent(binding.workspaceId) +
      '/c/' +
      encodeURIComponent(binding.channelId) +
      '?task=' +
      encodeURIComponent(task.id)
    );
  }
  if (binding.desktopLocation)
    return '请在 Ateam 打开「' + binding.desktopLocation + '」查看任务 #' + task.task_number + '。';
  return '请在 Ateam 的绑定群聊查看任务 #' + task.task_number + '。';
}

export class FeishuBridge {
  constructor({ config, journal, ateam, feishu, clock = Date.now, report = () => {} }) {
    Object.assign(this, { config, journal, ateam, feishu, clock, report });
  }

  // Called before the SDK acknowledges a delivery. No outbound calls happen here.
  receive(event) {
    const item = this.fromEnvelope(event);
    return item ? this.journal.accept(item) : false;
  }

  // CLI deliveries contain rendered text. Record the reference before doing HTTP
  // lookups so a transient error or process restart cannot lose an observed event.
  receiveReference({ chatId, openId, messageId, rootId }) {
    const item = this.source(chatId, openId, messageId, rootId);
    return item ? this.journal.accept({ ...item, lookupId: messageId }) : false;
  }

  fromEnvelope(event) {
    const { config } = this;
    const message = event?.message;
    const chatType = message?.chat_type;
    const personal = chatType === 'p2p';
    const openId = event?.sender?.sender_id?.open_id;
    const senderTenant = event?.sender?.tenant_key;
    if (
      event?.app_id !== config.appId ||
      event?.tenant_key !== config.tenantKey ||
      (senderTenant && senderTenant !== config.tenantKey) ||
      event?.sender?.sender_type !== 'user' ||
      (!personal && chatType !== 'group') ||
      message?.message_type !== 'text' ||
      !messageIdPattern.test(message.message_id ?? '')
    )
      return false;
    const rootId = personal
      ? message.message_id
      : message.root_id || (message.parent_id ? null : message.message_id);
    const item = this.source(message.chat_id, openId, message.message_id, rootId, chatType);
    const text = textFromMessage(message, config.botOpenId, !personal);
    if (!item || !text) return null;
    const source = { ...item, text, ...(config.quotedAnswers && { replyByQuote: true }) };
    if (personal) return source;
    // A normal quoted reply can have root_id and parent_id without being in a
    // topic. Match the surface where the person asked, quoting that exact question.
    const inThread = Boolean(message.thread_id) && message.message_id !== rootId;
    return { ...source, mainChatReplyTo: inThread ? undefined : message.message_id };
  }

  source(chatId, openId, messageId, rootId, chatType) {
    const { config } = this;
    const binding = bindingFor(config, chatId, chatType);
    const actor = config.actors.get(openId);
    if (
      !binding ||
      !actor ||
      !messageIdPattern.test(messageId ?? '') ||
      !messageIdPattern.test(rootId ?? '')
    )
      return null;
    return {
      key: keyFor(config.tenantKey, config.appId, messageId),
      topicKey: keyFor(config.tenantKey, config.appId, chatId, rootId),
      bindingKey: bindingKey(config, chatId, binding),
      chatId,
      chatType,
      rootId,
      openId,
      userId: actor.userId,
    };
  }

  runOnce() {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async run() {
    for (const { sequence, payload, attempts } of this.journal.pending(this.clock(), 8)) {
      const event = JSON.parse(payload);
      try {
        await this.process(event);
        this.journal.finish(sequence, 'processed');
      } catch (error) {
        const failure =
          error instanceof BridgeFailure ? error : new BridgeFailure('unexpected', true);
        if (failure.retryable) {
          this.journal.retry(
            sequence,
            this.clock() + Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5)),
          );
        } else {
          this.journal.finish(sequence, failure.code);
        }
        this.report('inbox', failure.code);
      }
    }

    for (const topic of this.journal.dueTopics(this.clock(), 8)) {
      if (bindingFor(this.config, topic.chatId, topic.chatType)?.relayAgentAnswers) {
        this.journal.scheduleTopic(topic.key, this.clock() + 60_000);
        continue;
      }
      try {
        const status = await this.publishProgress(topic);
        const settled = status === 'done' || status === 'closed';
        this.journal.scheduleTopic(topic.key, this.clock() + (settled ? 60_000 : 5000));
      } catch (error) {
        const failure =
          error instanceof BridgeFailure ? error : new BridgeFailure('unexpected', true);
        this.journal.scheduleTopic(
          topic.key,
          this.clock() + 15_000,
          failure.retryable ? null : failure.code,
        );
        this.report('outbound', failure.code);
      }
    }

    for (const stream of this.journal.dueQuotedReplyStreams(this.clock(), 8)) {
      try {
        await this.collectQuotedReplies(stream);
      } catch (error) {
        const now = this.clock();
        this.journal.scheduleQuotedReplyStream(
          stream.key,
          stream.afterSeq,
          now + pollDelay(now, stream.lastPromptAt),
        );
        this.report('answer', error instanceof BridgeFailure ? error.code : 'unexpected');
      }
    }

    for (const answer of this.journal.dueAnswers(this.clock(), 8)) {
      try {
        await this.publishAnswer(answer);
      } catch (error) {
        const failure =
          error instanceof BridgeFailure ? error : new BridgeFailure('unexpected', true);
        if (failure.retryable) {
          const now = this.clock();
          this.journal.scheduleAnswer(
            answer.key,
            answer.afterSeq,
            now + answerPollDelay(answer, now),
          );
        } else this.journal.rejectAnswer(answer.key, failure.code);
        this.report('answer', failure.code);
      }
    }
  }

  async process(event) {
    const { binding, actor } = currentBinding(this.config, event);
    if (event.lookupId) {
      if (!this.feishu.lookup) throw new BridgeFailure('cli_transport_required', true);
      const verified = this.fromEnvelope(await this.feishu.lookup(event));
      if (
        !verified ||
        verified.key !== event.key ||
        verified.topicKey !== event.topicKey ||
        verified.bindingKey !== event.bindingKey ||
        verified.openId !== event.openId
      ) {
        throw new BridgeFailure('feishu_message_mismatch');
      }
      this.journal.materialize(verified);
      event = verified;
    }
    await this.ateam.authorize(actor, binding);
    // An Agent-level binding has no project channel, so it creates no task and
    // names no coordinator: the person's own message already wakes the Agent.
    const direct = binding.workspaceId === null;
    let topic = this.journal.getTopic(event.topicKey);
    if (topic && topic.bindingKey !== event.bindingKey)
      throw new BridgeFailure('topic_binding_changed');
    if (direct && binding.relayAgentAnswers) {
      const prompt = await this.dispatchAnswer(actor, binding, event, null, undefined);
      if (!topic) {
        this.journal.saveTopic({ ...topicRecord(event, prompt.id, null), ready: true });
      }
      this.expectAnswer(event, prompt, null);
      return;
    }
    if (topic && topic.originKey !== event.key) {
      const task = direct ? undefined : await this.taskForTopic(actor, binding, topic);
      await this.ateam.send(actor, binding, {
        client_message_id: requestId('feishu.followup', event.key),
        content: literalMessage(event.text),
        reply_to_message_id: topic.messageId,
      });
      if (binding.relayAgentAnswers) await this.askForAnswer(actor, binding, event, topic, task);
      return;
    }

    if (!topic) {
      if (!direct) await this.ateam.coordinator(actor, binding);
      const messageId = await this.ateam.send(actor, binding, {
        client_message_id: requestId('feishu.root', event.key),
        content: literalMessage(event.text),
      });
      const taskId = direct
        ? null
        : await this.ateam.createTask(actor, binding, {
            title: event.text
              .split(/\r?\n/, 1)[0]
              .slice(0, 200)
              .replace(/[\uD800-\uDBFF]$/u, ''),
            body: event.text,
            source_message_id: messageId,
          });
      topic = topicRecord(event, messageId, taskId);
      this.journal.saveTopic(topic);
    }

    // Wake the configured channel member via a canonical mention, preserving the task
    // workflow's normal claim/assignment rules and any concurrent manual assignment.
    if (!topic.ready) {
      const task = direct ? undefined : await this.taskForTopic(actor, binding, topic);
      if (binding.relayAgentAnswers) {
        await this.askForAnswer(actor, binding, event, topic, task);
      } else {
        const handle = await this.ateam.coordinator(actor, binding);
        await this.ateam.send(actor, binding, {
          client_message_id: requestId('feishu.dispatch', event.key),
          content:
            '<ateam://agent/' +
            encodeURIComponent(handle) +
            '> 请处理本话题关联的任务 #task:' +
            task.task_number +
            '。验收条件见任务说明。需要交接时，指派任务并在本话题 @ 接手的 Agent，说明交付内容。',
          reply_to_message_id: topic.messageId,
        });
      }
      topic.ready = true;
      this.journal.saveTopic(topic);
    }
  }

  async askForAnswer(actor, binding, event, topic, task) {
    const prompt = await this.dispatchAnswer(actor, binding, event, topic, task);
    this.expectAnswer(event, prompt, binding.workspaceId === null ? null : topic.messageId);
  }

  async dispatchAnswer(actor, binding, event, topic, task) {
    const key = requestId('feishu.answer', event.key);
    const handle = await this.ateam.coordinator(actor, binding);
    const target = '#conv:' + binding.channelId + (topic ? '/thread:' + topic.messageId : '');
    const request = task
      ? '请处理 #task:' +
        task.task_number +
        ' 的这条飞书消息，并直接回答提问人。需要交接时，将内部交接留在本话题。'
      : '请回答这条飞书消息。';
    const content = event.replyByQuote
      ? "用 ateam message send --target '" +
        target +
        "' 回复，通过 --quote 引用消息头里的 msg_id。正文支持 Markdown，答复会回到原飞书对话。"
      : "用 ateam message send --target '" +
        target +
        (topic
          ? "' 在本话题发一条面向飞书的纯文本答复。"
          : "' 在这条私聊发一条面向飞书的纯文本答复。") +
        '第一行和最后一行照抄下列标记，中间只写给提问人的答复，最多 3500 字符。\n' +
        '[飞书回复 ' +
        key +
        ']\n给提问人的答复\n[/飞书回复]';
    return this.ateam.sendAnswerPrompt(actor, binding, {
      client_message_id: requestId('feishu.answer.dispatch', event.key),
      ...(topic ? { reply_to_message_id: topic.messageId } : {}),
      content:
        '<ateam://agent/' +
        encodeURIComponent(handle) +
        '> ' +
        request +
        '\n' +
        content +
        '\n\n' +
        literalMessage(event.text),
    });
  }

  expectAnswer(event, prompt, threadRootId) {
    const key = requestId('feishu.answer', event.key);
    const { topicKey, bindingKey, chatId, chatType, openId, userId, mainChatReplyTo } = event;
    const source = { topicKey, bindingKey, chatId, chatType, openId, userId, mainChatReplyTo };
    const createdAt = this.clock();
    if (event.replyByQuote) {
      source.promptId = prompt.id;
      this.journal.trackQuotedReply({
        key,
        streamKey: quotedReplyStreamKey(source, threadRootId),
        source,
        afterSeq: prompt.seq,
        createdAt,
      });
    } else {
      this.journal.expectAnswer(key, source, prompt.seq, createdAt);
    }
  }

  answerContext(source) {
    const { actor, binding } = currentBinding(this.config, source);
    const topic = this.journal.getTopic(source.topicKey);
    if (!binding.relayAgentAnswers || !topic || topic.bindingKey !== source.bindingKey)
      throw new BridgeFailure('feishu_answer_binding_changed');
    return {
      actor,
      binding,
      topic,
      threadRootId: binding.workspaceId === null ? null : topic.messageId,
    };
  }

  async collectQuotedReplies(stream) {
    const { actor, binding, topic, threadRootId } = this.answerContext(stream.source);
    await this.ateam.authorize(actor, binding);
    const page = await this.ateam.threadMessages(actor, binding, threadRootId, stream.afterSeq);
    const replies = [];
    let cursor = stream.afterSeq;
    for (const message of page.messages) {
      cursor = Math.max(cursor, message.seq);
      const promptId = message.metadata?.quote?.message_id;
      if (typeof promptId !== 'string') continue;
      const route = this.journal.quotedReplyRoute(stream.key, promptId);
      if (!route || message.seq <= route.afterSeq) continue;
      const text = publicAnswer(message, route.key, binding, topic, promptId);
      if (!text) continue;
      replies.push({
        key: requestId('feishu.answer.quoted-message', route.key, message.seq),
        source: { ...route.source, replySeq: message.seq },
        seq: message.seq,
        text,
      });
    }
    const now = this.clock();
    const nextAt = now + (page.has_more_after ? 0 : pollDelay(now, stream.lastPromptAt));
    this.journal.recordQuotedReplies(stream.key, replies, cursor, nextAt, now);
  }

  async migratePendingQuote(answer, { actor, binding, topic, threadRootId }) {
    const { key, source, selected, createdAt } = answer;
    const streamKey = quotedReplyStreamKey(source, threadRootId);
    let afterSeq = answer.afterSeq;
    if (selected !== null) {
      if (this.journal.quotedReplyRoute(streamKey, source.promptId)) return false;
      await this.ateam.authorize(actor, binding);
      const page = await this.ateam.threadMessages(actor, binding, threadRootId, afterSeq);
      const first = page.messages.find((m) => publicAnswer(m, key, binding, topic, source.promptId));
      // Keep using the former UUID for the already selected body. Start collecting
      // later quotes only once the prior selection's sequence can be recovered.
      if (!first || publicAnswer(first, key, binding, topic, source.promptId) !== selected)
        return false;
      afterSeq = first.seq;
    }
    const replacePending = selected === null;
    this.journal.trackQuotedReply({ key, streamKey, source, afterSeq, createdAt, replacePending });
    return replacePending;
  }

  async publishAnswer(answer) {
    const { key, source } = answer;
    checkAnswerRetryWindow(answer, this.clock());
    const context = this.answerContext(source);
    if (
      source.promptId &&
      source.replySeq === undefined &&
      (await this.migratePendingQuote(answer, context))
    )
      return;
    const { actor, binding, topic, threadRootId } = context;
    await this.ateam.authorize(actor, binding);
    let text = answer.selected;
    if (text === null) {
      const page = await this.ateam.threadMessages(actor, binding, threadRootId, answer.afterSeq);
      let cursor = answer.afterSeq;
      for (const message of page.messages) {
        cursor = Math.max(cursor, message.seq);
        text = publicAnswer(message, key, binding, topic, source.promptId);
        if (text) break;
      }
      if (!text) {
        const now = this.clock();
        const idleDelay = answerPollDelay(answer, now);
        this.journal.scheduleAnswer(key, cursor, now + (page.has_more_after ? 0 : idleDelay));
        return;
      }
      // Fix the payload before the external call, including when the reply succeeds but its ack is lost.
      this.journal.selectAnswer(key, text);
    }
    if (binding.workspaceId !== null) await this.taskForTopic(actor, binding, topic);
    await this.ateam.coordinator(actor, binding);
    await this.feishu.reply(
      {
        chatId: topic.chatId,
        chatType: source.chatType,
        rootId: topic.rootId,
        mainChatReplyTo: source.mainChatReplyTo,
        text,
        ...(source.promptId && { markdown: true }),
        uuid: key,
        openId: source.openId,
      },
      async (openId) => {
        const viewer = this.config.actors.get(openId);
        if (!viewer) throw new BridgeFailure('feishu_answer_audience_changed');
        await this.ateam.authorize(viewer, binding);
      },
      () => {
        const now = this.clock();
        checkAnswerRetryWindow(answer, now);
        this.journal.recordAnswerAttempt(key, now);
      },
    );
    this.journal.finishAnswer(key, 'sent');
  }

  async taskForTopic(actor, binding, topic) {
    const task = await this.ateam.task(actor, topic.taskId);
    if (
      task.place?.kind !== 'workspace' ||
      task.place.workspace_id !== binding.workspaceId ||
      task.place.conversation_id !== binding.channelId ||
      task.source_message_id !== topic.messageId ||
      !Number.isInteger(task.task_number)
    ) {
      throw new BridgeFailure('task_binding_mismatch');
    }
    return task;
  }

  async publishProgress(topic) {
    if (!topic.ready) return null;
    const { binding, actor } = currentBinding(this.config, topic);
    await this.ateam.authorize(actor, binding);
    const task = await this.taskForTopic(actor, binding, topic);
    const snapshot = keyFor(task.status, task.assignee?.id ?? null, task.closed_at ?? null);
    if (topic.lastNotice !== snapshot) {
      const announcement = topic.noticeCount
        ? 'Ateam 中的协作任务有更新。'
        : 'Ateam 已接收协作请求。';
      await this.feishu.reply({
        rootId: topic.rootId,
        chatId: topic.chatId,
        text: announcement + '\n' + taskLink(this.config, binding, task),
        uuid: requestId('feishu.notice', topic.key, topic.noticeCount),
      });
      topic.lastNotice = snapshot;
      topic.noticeCount++;
      this.journal.saveTopic(topic);
    }
    return task.status;
  }
}
