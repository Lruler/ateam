import { closeSync, constants, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  Client,
  defaultHttpInstance,
  Domain,
  EventDispatcher,
  LoggerLevel,
  WSClient,
} from '@larksuiteoapi/node-sdk';
import { ateamClient, BridgeFailure } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { Journal } from './journal.mjs';

const silent = { trace() {}, debug() {}, info() {}, warn() {}, error() {} };

function clientOptions(record, guard = () => {}, signal, adapter) {
  // Use a complete, scoped Axios client: SDK authentication uses post(), while resource calls use request().
  const httpInstance = defaultHttpInstance.create({
    timeout: 15_000,
    maxRedirects: 0,
    signal,
    ...(adapter && { adapter }),
  });
  httpInstance.interceptors.request.use((request) => {
    guard();
    return request;
  });
  httpInstance.interceptors.response.use((response) =>
    response.config.$return_headers
      ? { data: response.data, headers: response.headers }
      : response.data,
  );
  return {
    appId: record.appId,
    appSecret: record.appSecret,
    domain: record.brand === 'lark' ? Domain.Lark : Domain.Feishu,
    logger: silent,
    loggerLevel: LoggerLevel.error,
    httpInstance,
  };
}

// Never propagate SDK error objects, which can contain request headers or credentials.
async function feishuData(method, payload) {
  let code, status;
  try {
    const res = await method(payload);
    if (res?.code === 0 && res.data) return res.data;
    code = res?.code;
  } catch (error) {
    code = error?.response?.data?.code;
    status = error?.response?.status;
  }
  const retryable =
    status === 429 ||
    status >= 500 ||
    !Number.isInteger(code) ||
    [230020, 99991400, 99991663, 99991668].includes(code);
  throw new BridgeFailure(
    'feishu_api_' + (Number.isInteger(code) ? code : 'unavailable'),
    retryable,
  );
}

export async function createPrivateChat(record, name, { adapter } = {}) {
  const client = new Client(clientOptions(record, undefined, undefined, adapter));
  const data = await feishuData(client.im.v1.chat.create, {
    params: { user_id_type: 'open_id', uuid: record.groupRequestId },
    data: {
      name,
      chat_mode: 'group',
      chat_type: 'private',
      group_message_type: 'chat',
      external: false,
      owner_id: record.ownerOpenId,
      user_id_list: [record.ownerOpenId],
    },
  });
  if (typeof data.chat_id !== 'string' || !/^oc_[a-z0-9_-]+$/i.test(data.chat_id))
    throw new BridgeFailure('feishu_chat_id_missing', true);
  return data.chat_id;
}

async function verifyRoster(record, client, chat) {
  if (
    chat.chat_type !== 'private' ||
    chat.external !== false ||
    chat.tenant_key !== record.tenantKey ||
    (chat.user_count != null && String(chat.user_count) !== '1') ||
    (chat.bot_count != null && String(chat.bot_count) !== '1') ||
    (chat.agent_count != null && String(chat.agent_count) !== '0')
  )
    throw new BridgeFailure('feishu_answer_audience_changed');
  const path = { chat_id: record.chatId };
  let matches;
  try {
    if (chat.user_count != null && chat.bot_count != null && chat.agent_count != null) {
      // Reading members requires membership for this bot. Exactly one bot means it is this one.
      const members = await feishuData(client.im.v1.chatMembers.get, {
        path,
        params: { member_id_type: 'open_id', page_size: 100 },
      });
      if (
        members.has_more !== false ||
        members.trigger_security_conf_limit ||
        !Array.isArray(members.items)
      )
        throw new BridgeFailure('feishu_roster_incomplete', true);
      const [person] = members.items;
      matches =
        members.items.length === 1 &&
        person?.member_id_type === 'open_id' &&
        person.member_id === record.ownerOpenId &&
        person.tenant_key === record.tenantKey;
    } else {
      const list = await feishuData(client.request.bind(client), {
        method: 'GET',
        url: '/open-apis/im/v1/chats/' + encodeURIComponent(record.chatId) + '/members/list',
        params: { member_id_type: 'open_id', page_size: 100 },
      });
      if (
        list.has_more !== false ||
        list.truncations?.length ||
        !Array.isArray(list.users) ||
        !Array.isArray(list.bots) ||
        (list.user_total != null && String(list.user_total) !== String(list.users.length)) ||
        (list.bot_total != null && String(list.bot_total) !== String(list.bots.length))
      )
        throw new BridgeFailure('feishu_roster_incomplete', true);
      const [person] = list.users,
        [bot] = list.bots;
      matches =
        (list.agent_total == null || String(list.agent_total) === '0') &&
        (list.agents == null || (Array.isArray(list.agents) && list.agents.length === 0)) &&
        list.users.length === 1 &&
        list.bots.length === 1 &&
        person?.member_id === record.ownerOpenId &&
        person?.tenant_key === record.tenantKey &&
        bot?.app_id === record.appId &&
        bot?.member_id === record.botOpenId &&
        bot?.tenant_key === record.tenantKey;
    }
  } catch (error) {
    throw new BridgeFailure(
      'feishu_roster_unavailable_' + (error instanceof BridgeFailure ? error.code : 'network'),
      true,
    );
  }
  if (!matches) throw new BridgeFailure('feishu_answer_audience_changed');
}

function transport(record, client, guard, clearWarning) {
  return {
    async reply(
      { chatId, chatType, rootId, mainChatReplyTo, text, markdown, uuid, openId },
      authorizeViewer,
      beforeSend,
    ) {
      guard();
      const personal = chatType === 'p2p';
      const sameAudience = personal
        ? record.workspaceId === null && chatId !== record.chatId
        : chatId === record.chatId;
      if (!sameAudience || openId !== record.ownerOpenId)
        throw new BridgeFailure('feishu_answer_audience_changed');
      await authorizeViewer(openId);
      if (!personal) {
        const chat = await feishuData(client.im.v1.chat.get, { path: { chat_id: chatId } });
        await verifyRoster(record, client, chat);
        clearWarning();
      }
      guard();
      beforeSend();
      const plain = {
        content: JSON.stringify({ text }),
        msg_type: 'text',
        reply_in_thread: !personal && !mainChatReplyTo,
        uuid,
      };
      const rich = markdown && {
        ...plain,
        content: JSON.stringify({ zh_cn: { content: [[{ tag: 'md', text }]] } }),
        msg_type: 'post',
      };
      const data = await feishuData(client.im.v1.message.reply, {
        // Feishu replies in the chat containing this message. In P2P this is always
        // the verified owner's exact incoming message, even when they quoted a prior one.
        path: { message_id: personal ? rootId : (mainChatReplyTo ?? rootId) },
        // Retain the content when a formatted body would exceed Feishu's post limit.
        data: rich && Buffer.byteLength(JSON.stringify(rich)) <= 30_000 ? rich : plain,
      });
      if (!/^om_[a-z0-9_-]+$/i.test(data.message_id ?? ''))
        throw new BridgeFailure('feishu_answer_ack_missing', true);
    },
  };
}

export function startRegisteredRuntime(record, session, stateFile, onState, deps = {}) {
  const lifetime = new AbortController();
  function guard() {
    if (lifetime.signal.aborted) throw new BridgeFailure('feishu_connection_closed', true);
    session.assertCurrent();
  }
  guard();
  const options = clientOptions(record, guard, lifetime.signal, deps.adapter);
  const client = new Client(options);
  const actor = { userId: session.userId, token: session.token };
  const binding = {
    workspaceId: record.workspaceId,
    channelId: record.channelId,
    coordinatorId: record.agentId,
    relayAgentAnswers: true,
  };
  const config = {
    appId: record.appId,
    tenantKey: record.tenantKey,
    botOpenId: record.botOpenId,
    quotedAnswers: true,
    ateamOrigin: session.scope ?? session.origin,
    groups: new Map([[record.chatId, binding]]),
    ...(record.workspaceId === null && { personalChat: binding }),
    actors: new Map([[record.ownerOpenId, actor]]),
  };
  const ateam = ateamClient(session.origin, (url, init) => {
    guard();
    return (session.request ?? fetch)(url, {
      ...init,
      signal: AbortSignal.any([lifetime.signal, init.signal]),
    });
  });
  mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
  // Electron shares its process umask with other subsystems. Set permissions on this file only.
  closeSync(
    openSync(stateFile, constants.O_CREAT | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600),
  );
  const journal = new Journal(stateFile);
  let interval, deadline, socket, closing;
  let connectedOnce = false,
    phase = 'connecting',
    warning;
  function setWarning(value) {
    if (lifetime.signal.aborted || warning === value) return;
    warning = value;
    onState(phase, warning);
  }
  const bridge = new FeishuBridge({
    config,
    journal,
    ateam,
    feishu: transport(record, client, guard, () => setWarning(undefined)),
    report(stage, code) {
      if (stage === 'answer' && code.startsWith('feishu_roster_unavailable_')) {
        const reason = code.match(/_api_(\d+)$/)?.[1];
        setWarning(
          '飞书未能提供完整的群成员和机器人名单，答复保留并将重试。' +
            (reason ? '飞书错误码 ' + reason + '。' : ''),
        );
      }
    },
  });
  function work() {
    if (lifetime.signal.aborted) return;
    try {
      guard();
    } catch {
      fail();
      return;
    }
    void bridge.runOnce().catch(fail);
  }
  function close() {
    if (closing) return closing;
    lifetime.abort();
    clearTimeout(deadline);
    clearInterval(interval);
    closing = (async () => {
      try {
        socket?.close({ force: true });
      } finally {
        try {
          await bridge.running;
        } finally {
          journal.close();
        }
      }
    })();
    return closing;
  }
  function fail() {
    if (lifetime.signal.aborted) return;
    void close().catch(() => {});
    onState('failed');
  }
  function ready() {
    if (lifetime.signal.aborted) return;
    try {
      guard();
    } catch {
      fail();
      return;
    }
    clearTimeout(deadline);
    connectedOnce = true;
    phase = 'connected';
    onState(phase, warning);
    interval ??= setInterval(work, 2000);
    work();
  }
  function connecting() {
    if (lifetime.signal.aborted) return;
    if (!connectedOnce) deadline ??= setTimeout(fail, deps.connectTimeout ?? 35_000);
    phase = 'connecting';
    onState(phase, warning);
  }
  try {
    const dispatcher = new EventDispatcher({
      logger: silent,
      loggerLevel: LoggerLevel.error,
    }).register({
      'im.message.receive_v1': async (event) => {
        if (lifetime.signal.aborted) return;
        guard();
        if (bridge.receive(event)) setImmediate(work);
      },
    });
    socket = new (deps.WebSocketClient ?? WSClient)({
      ...options,
      handshakeTimeoutMs: 15_000,
      onReady: ready,
      onReconnected: ready,
      onReconnecting: connecting,
      onError: fail,
    });
    connecting();
    void Promise.resolve(socket.start({ eventDispatcher: dispatcher })).catch(fail);
  } catch {
    fail();
  }
  return { close };
}
