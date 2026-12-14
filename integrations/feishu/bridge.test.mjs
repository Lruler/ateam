import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { EventDispatcher } from '@larksuiteoapi/node-sdk';
import { ateamClient, BridgeFailure } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { Journal } from './journal.mjs';

const appId = 'cli_0123456789abcdef';
const tenantKey = 'tenant-test';
const botOpenId = 'ou_ateam';
const chatId = 'oc_pilot';
const rootId = 'om_testroot';
const actor = { userId: 'human-alice', token: 'test-alice' };
const peer = { userId: 'human-bob', token: 'test-bob' };
const config = {
  appId,
  tenantKey,
  botOpenId,
  ateamOrigin: 'https://ateam.invalid',
  taskLinkOrigin: 'https://ui.invalid',
  actors: new Map([
    ['ou_alice', actor],
    ['ou_bob', peer],
  ]),
  groups: new Map([
    [chatId, { workspaceId: 'project', channelId: 'channel', coordinatorId: 'agent-front' }],
  ]),
};

function event({
  messageId = rootId,
  root = null,
  openId = 'ou_alice',
  type = 'user',
  text = '@_user_1 添加邮箱校验\n需覆盖空值',
  chat = chatId,
} = {}) {
  return {
    app_id: appId,
    tenant_key: tenantKey,
    sender: { sender_type: type, tenant_key: tenantKey, sender_id: { open_id: openId } },
    message: {
      chat_id: chat,
      chat_type: 'group',
      message_type: 'text',
      message_id: messageId,
      ...(root ? { root_id: root, parent_id: root } : {}),
      content: JSON.stringify({ text }),
      mentions: [{ key: '@_user_1', id: { open_id: botOpenId } }],
    },
  };
}

test('accepts official 2.0 envelopes and ignores messages outside the authorized group', async () => {
  const journal = new Journal(':memory:');
  try {
    const bridge = new FeishuBridge({ config, journal });
    const initial = event();
    const { app_id, tenant_key, ...payload } = initial;
    const dispatcher = new EventDispatcher({}).register({
      'im.message.receive_v1': async (normalized) => bridge.receive(normalized),
    });
    const result = await dispatcher.invoke(
      {
        schema: '2.0',
        header: { app_id, tenant_key, event_id: 'evt_unit', event_type: 'im.message.receive_v1' },
        event: payload,
      },
      { needCheck: false },
    );
    assert.equal(result, true);
    assert.equal(bridge.receive(initial), false);
    assert.equal(bridge.receive(event({ messageId: 'om_bot', type: 'app' })), false);
    assert.equal(bridge.receive(event({ messageId: 'om_unknown', openId: 'ou_else' })), false);
    assert.equal(bridge.receive(event({ messageId: 'om_other', chat: 'oc_else' })), false);
    assert.equal(
      bridge.receive({ ...event({ messageId: 'om_cross' }), tenant_key: 'other' }),
      false,
    );
    const external = event({ messageId: 'om_cross_sender' });
    external.sender.tenant_key = 'other';
    assert.equal(bridge.receive(external), false);
    const unmentioned = event({ messageId: 'om_noat' });
    unmentioned.message.mentions = [];
    assert.equal(bridge.receive(unmentioned), false);
    const another = event({ messageId: 'om_other_mention', text: '@_user_1 请通知 @_user_10' });
    another.message.mentions.push({ key: '@_user_10', name: '小陈', id: { open_id: 'ou_bob' } });
    assert(bridge.receive(another));
    const accepted = journal.pending(Date.now(), 20);
    assert.equal(accepted.length, 2);
    assert.equal(JSON.parse(accepted[1].payload).text, '请通知 @小陈');
  } finally {
    journal.close();
  }
});

test('replays an interrupted write safely, preserves reply attribution and suppresses revoked notices', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ateam-feishu-unit-'));
  const path = join(directory, 'journal.db');
  const messages = new Map();
  const tasks = new Map();
  const notices = [];
  const actors = new Map(config.actors);
  const localConfig = { ...config, actors };
  let now = 10_000;
  let interrupted = true;
  let renewPeer = false;
  const stub = {
    async authorize(principal) {
      if (renewPeer && principal === peer) throw new BridgeFailure('ateam_session_required', true);
    },
    async coordinator() {
      return 'front-agent';
    },
    async send(principal, _binding, input) {
      if (!messages.has(input.client_message_id))
        messages.set(input.client_message_id, { principal, input });
      return input.client_message_id;
    },
    async createTask(_actor, _binding, input) {
      tasks.set(
        input.source_message_id,
        tasks.get(input.source_message_id) ?? {
          id: 'task',
          place: { kind: 'workspace', workspace_id: 'project', conversation_id: 'channel' },
          source_message_id: input.source_message_id,
          task_number: 1,
          status: 'todo',
        },
      );
      if (interrupted) {
        interrupted = false;
        throw new BridgeFailure('simulated_response_loss', true);
      }
      return 'task';
    },
    async task() {
      return [...tasks.values()][0];
    },
  };
  const createBridge = (journal) =>
    new FeishuBridge({
      config: localConfig,
      journal,
      ateam: stub,
      clock: () => now,
      feishu: {
        async reply(notice) {
          notices.push(notice);
        },
      },
    });
  let journal = new Journal(path);
  try {
    let bridge = createBridge(journal);
    assert(bridge.receive(event()));
    await bridge.runOnce();
    assert.equal(tasks.size, 1);
    assert.equal(messages.size, 1);
    assert.equal(notices.length, 0);
    journal.close();
    journal = new Journal(path);
    bridge = createBridge(journal);
    assert.equal(bridge.receive(event()), false);
    now += 2000;
    await bridge.runOnce();
    assert.equal(tasks.size, 1);
    assert.equal(messages.size, 2);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].rootId, rootId);
    assert.match(notices[0].text, /#\/chat\/w\/project\/c\/channel\?task=task/);
    assert.doesNotMatch(notices[0].text, /邮箱|alice|front-agent/);

    const followup = event({
      messageId: 'om_reply',
      root: rootId,
      openId: 'ou_bob',
      text: '@_user_1 补充短信校验',
    });
    renewPeer = true;
    assert(bridge.receive(followup));
    await bridge.runOnce();
    assert.equal(messages.size, 2);
    const renewed = { ...peer, token: 'renewed-bob' };
    actors.set('ou_bob', renewed);
    now += 1000;
    await bridge.runOnce();
    const followupWrite = [...messages.values()].at(-1);
    assert.deepEqual(followupWrite.principal, renewed);
    assert(followupWrite.input.reply_to_message_id);
    assert.match(followupWrite.input.content, /短信/);

    const task = [...tasks.values()][0];
    task.status = 'in_review';
    task.assignee = { id: 'agent-qa' };
    now += 6000;
    await bridge.runOnce();
    assert.equal(notices.length, 2);
    assert.notEqual(notices[0].uuid, notices[1].uuid);
    actors.delete('ou_alice');
    task.status = 'done';
    now += 6000;
    await bridge.runOnce();
    assert.equal(notices.length, 2);
  } finally {
    journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('expired Ateam sessions retry while denied permissions fail closed', async () => {
  let status = 401;
  const client = ateamClient('https://ateam.invalid', async () => new Response(null, { status }));
  await assert.rejects(client.assertCompatible(actor), {
    code: 'ateam_session_required',
    retryable: true,
  });
  status = 403;
  await assert.rejects(client.assertCompatible(actor), {
    code: 'ateam_http_403',
    retryable: false,
  });
});

test('answer polling starts after its actual dispatch in the selected thread', async () => {
  let messages;
  const client = ateamClient(config.ateamOrigin, async (url, init) => {
    const request = new URL(url);
    assert.equal(request.pathname, '/api/channels/channel/messages');
    if (init.method === 'POST')
      return Response.json({
        message: { id: 'dispatch', seq: 21, thread_root_id: 'root', conversation_id: 'channel' },
      });
    assert.equal(request.searchParams.get('thread_root_id'), 'root');
    assert.equal(request.searchParams.get('after_seq'), '21');
    return Response.json({ messages, has_more_after: false });
  });
  const binding = config.groups.get(chatId);
  assert.deepEqual(await client.sendAnswerPrompt(actor, binding, { reply_to_message_id: 'root' }), {
    id: 'dispatch',
    seq: 21,
  });
  await assert.rejects(client.sendAnswerPrompt(actor, binding, { reply_to_message_id: 'other' }), {
    code: 'ateam_answer_dispatch_mismatch',
  });
  messages = [{ id: 'next', seq: 22 }];
  assert.deepEqual((await client.threadMessages(actor, binding, 'root', 21)).messages, messages);
  messages[0].seq = 20;
  await assert.rejects(client.threadMessages(actor, binding, 'root', 21), {
    code: 'ateam_invalid_message_window',
  });
});

test('an older journal keeps unanswered requests and holds previously selected replies with unknown send times', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ateam-answer-migrate-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'bridge.db');
  const old = new DatabaseSync(path);
  old.exec(
    'CREATE TABLE agent_answers(request_key TEXT PRIMARY KEY, source TEXT NOT NULL, after_seq INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0, selected TEXT, outcome TEXT)',
  );
  const insert = old.prepare(
    'INSERT INTO agent_answers(request_key,source,after_seq,selected) VALUES(?,?,?,?)',
  );
  insert.run('pending', '{}', 7, null);
  insert.run('unknown', '{}', 8, '仅供核对的答复');
  old.close();
  const journal = new Journal(path);
  try {
    assert.deepEqual(
      journal.dueAnswers(10, 8).map((row) => row.key),
      ['pending'],
    );
    const state = journal.db
      .prepare("SELECT outcome,selected FROM agent_answers WHERE request_key='unknown'")
      .get();
    assert.equal(state.outcome, 'needs_reconciliation');
    assert.equal(state.selected, '仅供核对的答复');
  } finally {
    journal.close();
  }
});

test('slow failures defer from completion and leave capacity for fresh topics without reordering a thread', async () => {
  const journal = new Journal(':memory:');
  let now = 1000;
  const visited = [];
  try {
    const bridge = new FeishuBridge({ config, journal, clock: () => now });
    for (let i = 0; i < 9; i++) bridge.receive(event({ messageId: 'om_fair' + i }));
    bridge.receive(event({ messageId: 'om_later', root: 'om_fair0' }));
    bridge.process = async (e) => {
      visited.push(e.rootId);
      if (e.rootId !== 'om_fair8') {
        now += 2000;
        throw new BridgeFailure('slow_failure', true);
      }
    };
    await bridge.runOnce();
    assert.deepEqual(
      visited,
      Array.from({ length: 8 }, (_, i) => 'om_fair' + i),
    );
    const due = journal.pending(now, 12).map((r) => JSON.parse(r.payload));
    assert.equal(due[0].rootId, 'om_fair8');
    assert(!due.some((e) => e.rootId === 'om_fair7'), 'last failure waits from its own completion');
    assert.equal(due.filter((e) => e.rootId === 'om_fair0').length, 1);
    await bridge.runOnce();
    assert.equal(visited[8], 'om_fair8');
    assert.deepEqual(
      journal.db.prepare('SELECT attempts,outcome FROM inbox ORDER BY sequence DESC LIMIT 1').get()
        .attempts,
      0,
    );
  } finally {
    journal.close();
  }
});

test('an Agent-level binding relays a direct-pair answer without creating a task', async () => {
  const journal = new Journal(':memory:');
  const sent = [];
  const notices = [];
  const directConfig = {
    ...config,
    groups: new Map([
      [
        chatId,
        {
          workspaceId: null,
          channelId: 'dm-solo',
          coordinatorId: 'agent-solo',
          relayAgentAnswers: true,
        },
      ],
    ]),
  };
  const unexpected = (name) => () => assert.fail(name + ' must not run for a direct pair');
  const stub = {
    authorize: async () => {},
    coordinator: async () => 'solo-agent',
    send: unexpected('send separate raw message'),
    sendAnswerPrompt: async (_actor, binding, input) => {
      assert.equal(binding.channelId, 'dm-solo');
      sent.push(input);
      return { id: 'om_prompt', seq: 2 };
    },
    createTask: unexpected('createTask'),
    task: unexpected('task'),
    threadMessages: async (_actor, _binding, threadRoot) => {
      assert.equal(threadRoot, null);
      return {
        has_more_after: false,
        messages: [
          {
            id: 'om_answer',
            seq: 3,
            from_kind: 'agent',
            from_agent_id: 'agent-solo',
            conversation_id: 'dm-solo',
            thread_root_id: null,
            content: '[飞书回复 ' + requestIdForTest(sent[0]) + ']\n已处理\n[/飞书回复]',
          },
        ],
      };
    },
  };
  // The answer key is derived from the event, so read it from the dispatched prompt marker.
  function requestIdForTest(prompt) {
    return prompt.content.match(/\[飞书回复 ([\w-]+)\]/)[1];
  }
  const bridge = new FeishuBridge({
    config: directConfig,
    journal,
    ateam: stub,
    feishu: { reply: async (notice) => notices.push(notice) },
  });
  try {
    assert(bridge.receive(event()));
    await bridge.runOnce();
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /来自飞书/);
    assert.doesNotMatch(sent[0].content, /#task:|\/thread:/);
    assert.match(sent[0].content, /<ateam:\/\/agent\/solo-agent>/);
    assert.match(sent[0].content, /#conv:dm-solo/);
    assert.equal(sent[0].reply_to_message_id, undefined);
    await bridge.runOnce();
    assert.equal(notices.length, 1);
    assert.equal(notices[0].text, '已处理');
    assert.equal(notices[0].rootId, rootId);
  } finally {
    journal.close();
  }
});
