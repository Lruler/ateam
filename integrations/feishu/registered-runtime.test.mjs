import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Journal } from './journal.mjs';
import { startRegisteredRuntime, createPrivateChat } from './registered-runtime.mjs';

const record = {
  appId: 'cli_000000000000000a',
  appSecret: 'local-fixture',
  tenantKey: 'tenant',
  brand: 'feishu',
  ownerOpenId: 'ou_owner',
  botOpenId: 'ou_bot',
  groupRequestId: '8ddbffd2-b5cf-4ed5-95be-18f8817c2465',
  chatId: 'oc_group',
  workspaceId: 'w',
  channelId: 'c',
  agentId: 'agent',
};
const markdownAnswer = '    17 * 23\n\n## 结果\n\n**391**\n\n[详情](https://example.test/)\n';

// Exercise the installed SDK, its token manager, and the authenticated resource clients.
function mockAdapter(onRequest, onToken = () => {}) {
  return async (config) => {
    const path = new URL(config.url).pathname;
    assert.equal(config.maxRedirects, 0);
    let data;
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      assert.equal(config.method, 'post');
      const body = JSON.parse(config.data);
      assert.equal(body.app_id, record.appId);
      assert.equal(body.app_secret, record.appSecret);
      onToken();
      data = { code: 0, tenant_access_token: 'fixture-token', expire: 7200 };
    } else {
      assert.equal(config.headers.Authorization, 'Bearer fixture-token');
      data = onRequest(path, config);
    }
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
}

test('real SDK fetches a token and creates the private group once with the registration idempotency key', async () => {
  let request,
    authenticated = 0;
  const adapter = mockAdapter(
    (path, config) => {
      assert.equal(path, '/open-apis/im/v1/chats');
      assert.equal(config.method, 'post');
      request = { params: config.params, data: JSON.parse(config.data) };
      return { code: 0, data: { chat_id: 'oc_created' } };
    },
    () => authenticated++,
  );
  assert.equal(await createPrivateChat(record, '我的 Agent', { adapter }), 'oc_created');
  assert.equal(authenticated, 1);
  assert.deepEqual(request.params, { user_id_type: 'open_id', uuid: record.groupRequestId });
  assert.deepEqual(request.data, {
    name: '我的 Agent',
    chat_type: 'private',
    chat_mode: 'group',
    external: false,
    owner_id: 'ou_owner',
    user_id_list: ['ou_owner'],
    group_message_type: 'chat',
  });
});

function fixture(
  t,
  {
    timeout = 1000,
    extraBot = false,
    extraAgent = false,
    revokeOnRoster = false,
    missingCount = false,
    incompleteList = false,
    direct = false,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'ateam-registered-')),
    file = join(dir, 'state.sqlite');
  let socket,
    current = true,
    checked = false,
    promptId,
    source,
    seq = 0,
    chatRead = false;
  const states = [],
    replies = [],
    warnings = [],
    prompts = [];
  const chat = {
    chat_type: 'private',
    external: false,
    tenant_key: 'tenant',
    user_count: '1',
    bot_count: extraBot && !missingCount ? '2' : '1',
    ...(missingCount ? {} : { agent_count: '0' }),
  };
  const data = (data) => ({ code: 0, data });
  const adapter = mockAdapter((path, req) => {
    if (path === '/open-apis/im/v1/chats/oc_group') {
      chatRead = true;
      return data(chat);
    }
    if (path === '/open-apis/im/v1/chats/oc_group/members/list') {
      assert.equal(req.params.member_types, undefined);
      return data({
        users: [{ member_id: 'ou_owner', tenant_key: 'tenant' }],
        bots: [
          { member_id: 'ou_bot', app_id: record.appId, tenant_key: 'tenant' },
          ...(extraBot ? [{ app_id: 'other' }] : []),
        ],
        has_more: incompleteList,
        ...(extraAgent && { agents: [{ member_id: 'ou_extra_agent' }] }),
        truncations: [],
      });
    }
    if (path === '/open-apis/im/v1/chats/oc_group/members') {
      if (revokeOnRoster) current = false;
      return data({
        items: [{ member_id: 'ou_owner', tenant_key: 'tenant', member_id_type: 'open_id' }],
        has_more: false,
      });
    }
    assert.match(path, /^\/open-apis\/im\/v1\/messages\/om_\w+\/reply$/);
    assert.equal(req.method, 'post');
    replies.push({ path: { message_id: path.split('/').at(-2) }, data: JSON.parse(req.data) });
    return data({ message_id: 'om_response' });
  });
  class WS {
    constructor(callbacks) {
      socket = this;
      this.callbacks = callbacks;
    }
    start({ eventDispatcher }) {
      this.dispatcher = eventDispatcher;
    }
    close() {
      this.closed = true;
    }
  }
  const task = () => ({
    id: 'task',
    task_number: 1,
    status: 'todo',
    source_message_id: source,
    place: { kind: 'workspace', workspace_id: 'w', conversation_id: 'c' },
  });
  async function request(url, init) {
    assert(checked, 'each Ateam request must recheck the desktop session');
    checked = false;
    assert(current);
    assert.equal(init.headers.authorization, 'Bearer fixture');
    const path = new URL(url).pathname;
    const input = init.body && JSON.parse(init.body);
    let value;
    if (path === '/api/me') value = { id: 'me' };
    else if (direct && path === '/api/direct-pairs')
      value = {
        direct_pairs: [
          {
            conversation_id: 'c',
            read_only: false,
            counterpart: { kind: 'agent', id: 'agent', status: 'active' },
          },
        ],
      };
    else if (path === '/api/workspaces/w/channels')
      value = { channels: [{ id: 'c', is_member: true }] };
    else if (path === '/api/conversations/c/members')
      value = { members: [{ kind: 'agent', name: 'dev', agent_id: 'agent' }] };
    else if (path === '/api/tasks/from-message') value = { success: true, task: task() };
    else if (path === '/api/tasks/task') value = { task: task() };
    else if (path === '/api/channels/c/messages' && input) {
      const id = 'm' + ++seq;
      if (direct || input.reply_to_message_id) {
        prompts.push(input.content);
        promptId = id;
      } else source = id;
      value = {
        message: {
          id,
          conversation_id: 'c',
          seq,
          thread_root_id: input.reply_to_message_id ?? null,
        },
      };
    } else if (path === '/api/channels/c/messages' && !input) {
      const result = {
        id: 'result',
        seq: seq + 3,
        from_kind: 'agent',
        from_agent_id: 'agent',
        conversation_id: 'c',
        thread_root_id: direct ? null : source,
        content: markdownAnswer,
        metadata: { quote: { message_id: promptId } },
      };
      value = {
        has_more_after: false,
        messages: [
          {
            ...result,
            id: 'ordinary-chat-reply',
            seq: seq + 1,
            content: 'Only inside Ateam',
            metadata: null,
          },
          {
            ...result,
            id: 'answer-for-a-different-request',
            seq: seq + 2,
            content: 'Answer to another question',
            metadata: { quote: { message_id: 'another-prompt' } },
          },
          result,
        ],
      };
    } else throw Error('unknown mock endpoint');
    return Response.json(value);
  }
  const guard = () => {
    assert(current, 'identity changed');
    checked = true;
  };
  const runtime = startRegisteredRuntime(
    direct ? { ...record, workspaceId: null } : record,
    {
      scope: 'embedded',
      userId: 'me',
      token: 'fixture',
      origin: 'http://127.0.0.1:1',
      request,
      assertCurrent: guard,
    },
    file,
    (s, message) => {
      states.push(s);
      if (message) warnings.push(message);
    },
    { adapter, WebSocketClient: WS, connectTimeout: timeout },
  );
  t.after(async () => {
    await runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function receive({
    p2p = false,
    chatId = p2p ? 'oc_private' : 'oc_group',
    openId = 'ou_owner',
    messageId = p2p ? 'om_private' : 'om_question',
    mentionsBot = !p2p,
    replyTo,
  } = {}) {
    await socket.dispatcher.invoke(
      {
        schema: '2.0',
        header: { app_id: record.appId, tenant_key: 'tenant', event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_type: 'user', sender_id: { open_id: openId } },
          message: {
            chat_id: chatId,
            chat_type: p2p ? 'p2p' : 'group',
            message_id: messageId,
            ...(replyTo && { root_id: replyTo, parent_id: replyTo }),
            message_type: 'text',
            content: JSON.stringify({ text: mentionsBot ? '@_user_1 17 × 23' : '17 × 23' }),
            mentions: mentionsBot ? [{ key: '@_user_1', id: { open_id: 'ou_bot' } }] : [],
          },
        },
      },
      false,
    );
  }
  async function ask() {
    await receive();
    for (let i = 0; i < 200 && !chatRead; i++) await delay(5);
    assert(chatRead, 'the SDK event reached the answer audience check');
    await delay(10);
  }
  return {
    states,
    warnings,
    socket,
    runtime,
    file,
    replies,
    prompts,
    receive,
    ask,
    readGroup: () => chatRead,
  };
}

test('owner private messages reach the Agent without an @ and reply to the original private message', async (t) => {
  const h = fixture(t, { direct: true, extraBot: true });
  h.socket.callbacks.onReady();
  await h.receive({ p2p: true, replyTo: 'om_parent' });
  for (let i = 0; i < 100 && !h.replies.length; i++) await delay(5);
  assert.equal(h.prompts.length, 1, 'only the private message is dispatched to the Agent');
  assert.match(h.prompts[0], /17 × 23/);
  assert.match(h.prompts[0], /--quote.*msg_id/);
  assert.doesNotMatch(h.prompts[0], /3500|纯文本|\[飞书回复/);
  assert.equal(h.replies.length, 1);
  assert.deepEqual(h.replies[0].path, { message_id: 'om_private' });
  assert.equal(h.replies[0].data.reply_in_thread, false);
  assert.equal(h.replies[0].data.msg_type, 'post');
  assert.deepEqual(JSON.parse(h.replies[0].data.content), {
    zh_cn: { content: [[{ tag: 'md', text: markdownAnswer }]] },
  });
  assert.equal(h.readGroup(), false, 'private replies never look up the group');
});

test('P2P ignores other senders, mismatched destinations and project-bound bots', async (t) => {
  const personal = fixture(t, { direct: true });
  const project = fixture(t);
  personal.socket.callbacks.onReady();
  project.socket.callbacks.onReady();
  await personal.receive({ p2p: true, openId: 'ou_other', messageId: 'om_stranger' });
  await personal.receive({ p2p: true, chatId: 'oc_group', messageId: 'om_forged' });
  await personal.receive({ p2p: true, chatId: 'not_a_chat', messageId: 'om_malformed' });
  await personal.receive({ mentionsBot: false, messageId: 'om_no_mention' });
  await project.receive({ p2p: true });
  await personal.receive({ p2p: true, messageId: 'om_private_barrier' });
  for (let i = 0; i < 100 && !personal.replies.length; i++) await delay(5);
  assert.equal(personal.prompts.length, 1);
  assert.deepEqual(
    personal.replies.map((reply) => reply.path.message_id),
    ['om_private_barrier'],
  );
  assert.equal(project.prompts.length, 0);
  assert.equal(project.replies.length, 0);
});

test('SDK readiness, real event normalization, private audience and inline reply', async (t) => {
  const h = fixture(t);
  assert.deepEqual(h.states, ['connecting']);
  h.socket.callbacks.onReady();
  assert.deepEqual(h.states, ['connecting', 'connected']);
  await h.ask();
  assert.equal(h.replies.length, 1);
  assert.deepEqual(h.replies[0].path, { message_id: 'om_question' });
  assert.equal(h.replies[0].data.reply_in_thread, false);
  assert.equal(h.replies[0].data.msg_type, 'post');
  assert.equal(JSON.parse(h.replies[0].data.content).zh_cn.content[0][0].text, markdownAnswer);
  await h.runtime.close();
  assert(h.socket.closed);
  assert.equal(statSync(h.file).mode & 0o777, 0o600);
  new Journal(h.file).close();
});
test('additional bot in the private group and logout during roster verification suppress replies', async (t) => {
  for (const option of [{ extraBot: true }, { revokeOnRoster: true }]) {
    const h = fixture(t, option);
    h.socket.callbacks.onReady();
    await h.ask();
    assert.deepEqual(h.replies, []);
    await h.runtime.close();
  }
});
test('missed initial handshake times out, closes the socket and releases the SQLite journal', async (t) => {
  const h = fixture(t, { timeout: 20 });
  await delay(60);
  assert.deepEqual(h.states, ['connecting', 'failed']);
  assert(h.socket.closed);
  h.socket.callbacks.onReady();
  assert.deepEqual(h.states, ['connecting', 'failed']);
  new Journal(h.file).close();
});

test('older chat responses without agent_count use the full user and bot roster', async (t) => {
  const old = fixture(t, { missingCount: true });
  old.socket.callbacks.onReady();
  await old.ask();
  assert.equal(old.replies.length, 1);
  const extra = fixture(t, { missingCount: true, extraBot: true });
  extra.socket.callbacks.onReady();
  await extra.ask();
  assert.deepEqual(extra.replies, []);
  const otherAgent = fixture(t, { missingCount: true, extraAgent: true });
  otherAgent.socket.callbacks.onReady();
  await otherAgent.ask();
  assert.deepEqual(otherAgent.replies, []);
  const incomplete = fixture(t, { missingCount: true, incompleteList: true });
  incomplete.socket.callbacks.onReady();
  await incomplete.ask();
  assert.deepEqual(incomplete.replies, []);
  assert.match(incomplete.warnings[0], /名单.*重试/);
  await incomplete.runtime.close();
  const journal = new Journal(incomplete.file);
  try {
    assert.equal(journal.dueAnswers(Number.MAX_SAFE_INTEGER, 1).length, 1);
  } finally {
    journal.close();
  }
});
test('temporary network loss beyond the first-connect deadline can reconnect and answer', async (t) => {
  const h = fixture(t, { timeout: 20 });
  h.socket.callbacks.onReady();
  h.socket.callbacks.onReconnecting();
  await delay(80);
  assert(!h.socket.closed);
  h.socket.callbacks.onReconnected();
  assert.deepEqual(h.states, ['connecting', 'connected', 'connecting', 'connected']);
  await h.ask();
  assert.equal(h.replies.length, 1);
});
