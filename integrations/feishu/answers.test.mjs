import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BridgeFailure } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { Journal } from './journal.mjs';

const chatId = 'oc_answer_test';
const rootId = 'om_root';
const channelId = 'channel';
const coordinatorId = 'coordinator';

function setup(t, { enable = true, persistent = false, pageSize = Infinity, quoted = false } = {}) {
  const directory = persistent ? mkdtempSync(join(tmpdir(), 'feishu-answer-')) : null;
  const path = directory ? join(directory, 'journal.db') : ':memory:';
  const binding = { workspaceId: 'workspace', channelId, coordinatorId };
  if (enable) binding.relayAgentAnswers = true;
  const actors = new Map([
    ['ou_alice', { userId: 'alice' }],
    ['ou_bob', { userId: 'bob' }],
  ]);
  const config = {
    appId: 'test-app',
    tenantKey: 'test-tenant',
    botOpenId: 'ou_bot',
    ateamOrigin: 'https://ateam.invalid',
    quotedAnswers: quoted,
    groups: new Map([[chatId, binding]]),
    actors,
  };
  let journal = new Journal(path);
  let now = 100_000;
  let seq = 0;
  let bridge;
  let task;
  const writes = new Map();
  const rows = [];
  const reads = [];
  const prompts = [];
  const notices = [];
  const attempts = [];
  const denied = new Set();
  function saveWrite(input) {
    if (!writes.has(input.client_message_id))
      writes.set(input.client_message_id, { id: 'message-' + ++seq, seq });
    return writes.get(input.client_message_id);
  }
  const ateam = {
    async authorize(actor) {
      if (denied.has(actor.userId)) throw new BridgeFailure('ateam_http_403');
    },
    async coordinator() {
      return 'pilot';
    },
    async send(_actor, _binding, input) {
      return saveWrite(input).id;
    },
    async createTask(_actor, _binding, input) {
      task = {
        id: 'task',
        task_number: 1,
        status: 'todo',
        source_message_id: input.source_message_id,
        place: { kind: 'workspace', workspace_id: binding.workspaceId, conversation_id: channelId },
      };
      return task.id;
    },
    async task() {
      return task;
    },
    async sendAnswerPrompt(actor, _binding, input) {
      const dispatch = saveWrite(input);
      const marker = input.content.match(
        /\[飞书回复 [0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\]/i,
      )?.[0];
      if (quoted) assert.match(input.content, /--quote/);
      else assert.ok(marker, 'each legacy dispatch gives the agent an answer marker');
      assert.equal(input.reply_to_message_id, task.source_message_id);
      prompts.push({ ...dispatch, marker, actor: actor.userId });
      return dispatch;
    },
    async threadMessages(_actor, _binding, threadId, afterSeq) {
      assert.equal(threadId, task.source_message_id);
      reads.push({ at: now, afterSeq });
      const remaining = rows.filter((m) => m.seq > afterSeq);
      return {
        messages: remaining.slice(0, pageSize),
        has_more_after: remaining.length > pageSize,
      };
    },
  };
  const feishu = {
    async reply(notice, _authorizeViewer, beforeSend) {
      if (notice.openId) beforeSend();
      attempts.push(notice);
      if (notice.openId && feishu.loseNextAck) {
        feishu.loseNextAck = false;
        throw new BridgeFailure('lost_reply_ack', true);
      }
      notices.push(notice);
    },
  };
  function connect() {
    bridge = new FeishuBridge({ config, journal, ateam, feishu, clock: () => now });
  }
  connect();
  t.after(() => {
    journal.close();
    if (directory) rmSync(directory, { recursive: true });
  });
  return {
    prompts,
    reads,
    attempts,
    denied,
    feishu,
    actors,
    answers: () => notices.filter((n) => n.openId),
    storedAnswer(key) {
      return journal.db
        .prepare('SELECT outcome, selected FROM agent_answers WHERE request_key=?')
        .get(key);
    },
    storedSource(key) {
      return JSON.parse(
        journal.db.prepare('SELECT source FROM agent_answers WHERE request_key=?').get(key).source,
      );
    },
    restoreSingleReplyState(prompt, selected) {
      const route = journal.db
        .prepare('SELECT request_key,stream_key,source FROM quoted_reply_routes WHERE prompt_id=?')
        .get(prompt.id);
      journal.db.prepare('DELETE FROM quoted_reply_routes WHERE prompt_id=?').run(prompt.id);
      journal.db.prepare('DELETE FROM quoted_reply_streams WHERE stream_key=?').run(route.stream_key);
      journal.expectAnswer(route.request_key, JSON.parse(route.source), prompt.seq, now);
      if (selected !== null) {
        journal.selectAnswer(route.request_key, selected);
        journal.recordAnswerAttempt(route.request_key, now);
      }
      return route.request_key;
    },
    rewindQuotedStream(prompt) {
      const route = journal.db
        .prepare('SELECT stream_key FROM quoted_reply_routes WHERE prompt_id=?')
        .get(prompt.id);
      journal.scheduleQuotedReplyStream(route.stream_key, prompt.seq, 0);
    },
    setTaskState(status, assigneeId) {
      task.status = status;
      task.assignee = { id: assigneeId };
    },
    ask(messageId = rootId, openId = 'ou_alice', threadId) {
      return bridge.receive({
        app_id: config.appId,
        tenant_key: config.tenantKey,
        sender: { sender_type: 'user', sender_id: { open_id: openId } },
        message: {
          chat_id: chatId,
          chat_type: 'group',
          message_id: messageId,
          message_type: 'text',
          thread_id: threadId,
          ...(messageId !== rootId ? { root_id: rootId } : {}),
          content: JSON.stringify({ text: '@_user_1 你好，你是谁？' }),
          mentions: [{ key: '@_user_1', id: { open_id: config.botOpenId } }],
        },
      });
    },
    addMessage(content, overrides = {}) {
      rows.push({
        id: 'message-' + ++seq,
        seq,
        conversation_id: channelId,
        content,
        from_kind: 'agent',
        from_agent_id: coordinatorId,
        thread_root_id: task.source_message_id,
        ...overrides,
      });
    },
    async tick(elapsed = 60_001) {
      now += elapsed;
      await bridge.runOnce();
    },
    reopen() {
      journal.close();
      journal = new Journal(path);
      connect();
    },
  };
}

test('a binding with no answer opt-in keeps conversation text out of Feishu', async (t) => {
  const h = setup(t, { enable: false });
  assert(h.ask());
  await h.tick();
  h.addMessage('内部交接记录');
  await h.tick();
  assert.equal(h.prompts.length, 0);
  assert.deepEqual(h.answers(), []);
  assert.equal(h.attempts.length, 1);
  assert.doesNotMatch(h.attempts[0].text, /内部交接记录/);
});

test('only the marked coordinator answer in its bound channel and thread is delivered', async (t) => {
  const h = setup(t);
  assert(h.ask());
  await h.tick();
  const { marker } = h.prompts[0];
  const withheld = marker + '\n内部交接记录\n[/飞书回复]';
  h.addMessage(withheld, { from_kind: 'human', from_agent_id: null });
  h.addMessage(withheld, { from_agent_id: 'other-agent' });
  h.addMessage(withheld, { thread_root_id: 'other-root' });
  h.addMessage(withheld, { conversation_id: 'other-channel' });
  h.addMessage('[飞书回复 00000000-0000-4000-8000-000000000000]\n内部交接记录\n[/飞书回复]');
  h.addMessage('内部交接记录\n' + withheld);
  h.addMessage(marker + '\n缺少结束标记的内部记录。');
  h.addMessage(withheld + '\n内部交接记录');
  await h.tick();
  assert.deepEqual(h.answers(), []);
  h.addMessage(marker + '\n我是这个项目的验收助手。\n[/飞书回复]');
  await h.tick();
  assert.deepEqual(
    h.answers().map(({ chatId, rootId, text, openId }) => ({ chatId, rootId, text, openId })),
    [{ chatId, rootId, text: '我是这个项目的验收助手。', openId: 'ou_alice' }],
  );
});

test('answer mode sends only the conversational reply throughout task progress', async (t) => {
  const h = setup(t);
  assert(h.ask());
  await h.tick();
  h.setTaskState('in_progress', coordinatorId);
  await h.tick();
  h.setTaskState('in_review', 'reviewer');
  await h.tick();
  assert.deepEqual(h.attempts, [], 'creation, assignment and review should remain silent');

  h.addMessage(h.prompts[0].marker + '\n你好，我是你的助手。\n[/飞书回复]');
  await h.tick();
  h.setTaskState('done', 'reviewer');
  await h.tick();
  assert.deepEqual(
    h.attempts.map(({ openId, text }) => ({ openId, text })),
    [{ openId: 'ou_alice', text: '你好，我是你的助手。' }],
  );
});

test('ordinary group questions and quoted follow-ups receive inline replies to the exact question', async (t) => {
  const h = setup(t);
  assert(h.ask());
  await h.tick();
  assert(h.ask('om_followup', 'ou_bob'));
  await h.tick();
  assert.equal(h.prompts.length, 2);
  const [first, followup] = h.prompts;
  assert.notEqual(first.marker, followup.marker);
  h.addMessage(followup.marker + '\n回复补充问题。\n[/飞书回复]');
  h.addMessage(first.marker + '\n回复最初的问题。\n[/飞书回复]');
  await h.tick();
  await h.tick();
  assert.deepEqual(
    h
      .answers()
      .map((n) => [n.openId, n.rootId, n.mainChatReplyTo, n.text])
      .sort(),
    [
      ['ou_alice', rootId, rootId, '回复最初的问题。'],
      ['ou_bob', rootId, 'om_followup', '回复补充问题。'],
    ],
  );
  assert.equal(h.ask('om_followup', 'ou_bob'), false);
  await h.tick();
  assert.equal(h.answers().length, 2);
});

test('a question posted inside an existing Feishu topic keeps its reply in that topic', async (t) => {
  const h = setup(t);
  assert(h.ask());
  await h.tick();
  assert(h.ask('om_in_thread', 'ou_bob', 'omt_topic'));
  await h.tick();
  h.addMessage(h.prompts[1].marker + '\n话题内的回复。\n[/飞书回复]');
  await h.tick();
  assert.equal(h.answers().length, 1);
  assert.equal(h.answers()[0].rootId, rootId);
  assert.equal(h.answers()[0].mainChatReplyTo, undefined);
});

test('quoted progress and a later result are both sent once, including across a restart', async (t) => {
  const h = setup(t, { quoted: true, persistent: true });
  assert(h.ask());
  await h.tick(0);
  const quote = (message_id) => ({ quote: { message_id } });
  const first = quote(h.prompts[0].id);
  h.addMessage('正在查询。', { metadata: first });
  await h.tick(5000);
  assert.deepEqual(h.answers().map((n) => n.text), ['正在查询。']);

  h.reopen();
  assert(h.ask('om_followup', 'ou_bob'));
  await h.tick();
  h.addMessage('没有引用的内部记录。');
  h.addMessage('错误的话题', { metadata: first, thread_root_id: 'other-thread' });
  h.addMessage('其他 Agent 的内容', { metadata: first, from_agent_id: 'other-agent' });
  h.addMessage('另一条提问的答复。', { metadata: quote(h.prompts[1].id) });
  h.addMessage('## 完整结果\n\n**24 项**', { metadata: first });
  await h.tick(7 * 60_000);
  await h.tick(7 * 60_000);
  assert.deepEqual(
    h.answers().map((n) => [n.mainChatReplyTo, n.openId, n.text]),
    [
      [rootId, 'ou_alice', '正在查询。'],
      ['om_followup', 'ou_bob', '另一条提问的答复。'],
      [rootId, 'ou_alice', '## 完整结果\n\n**24 项**'],
    ],
  );
  assert(h.answers().every((n) => n.markdown));
  assert.equal(new Set(h.answers().map((n) => n.uuid)).size, 3);
});

test('a quote retry keeps its own UUID while the next quoted reply can be sent', async (t) => {
  const h = setup(t, { quoted: true, persistent: true });
  assert(h.ask());
  await h.tick(0);
  const metadata = { quote: { message_id: h.prompts[0].id } };
  h.addMessage('进度', { metadata });
  h.addMessage('结果', { metadata });
  h.feishu.loseNextAck = true;
  await h.tick(5000);
  h.reopen();
  await h.tick(10_000);
  await h.tick(10_000);
  assert.deepEqual(h.attempts.map((n) => n.text), ['进度', '结果', '进度']);
  assert.equal(h.attempts[0].uuid, h.attempts[2].uuid);
  assert.notEqual(h.attempts[0].uuid, h.attempts[1].uuid);
  assert.deepEqual(h.answers().map((n) => n.text), ['结果', '进度']);
});

test('older pending quote rows retain a selected reply UUID and collect further replies', async (t) => {
  for (const selected of [null, '旧版已选进度']) {
    const h = setup(t, { quoted: true, persistent: true });
    assert(h.ask());
    await h.tick(0);
    const [prompt] = h.prompts;
    const oldKey = h.restoreSingleReplyState(prompt, selected);
    const metadata = { quote: { message_id: prompt.id } };
    const firstReply = selected ?? '旧版待选进度';
    h.addMessage(firstReply, { metadata });
    h.addMessage('新版应发送完整结果', { metadata });
    h.reopen();
    await h.tick(5000);
    await h.tick(5000);
    h.rewindQuotedStream(prompt);
    await h.tick(5000);
    assert.deepEqual(h.answers().map((n) => n.text), [firstReply, '新版应发送完整结果']);
    assert.equal(h.answers()[0].uuid === oldKey, selected !== null);
    assert.notEqual(h.answers()[1].uuid, oldKey);
  }
});

test('a lost Feishu acknowledgement reuses the reply UUID after reopening the journal', async (t) => {
  const h = setup(t, { persistent: true });
  assert(h.ask());
  await h.tick();
  h.addMessage(h.prompts[0].marker + '\n可重试的答复。\n[/飞书回复]');
  h.feishu.loseNextAck = true;
  await h.tick();
  assert.equal(h.answers().length, 0);
  h.reopen();
  await h.tick();
  await h.tick();
  const sent = h.attempts.filter((n) => n.openId);
  assert.equal(sent.length, 2);
  assert.ok(sent[0].uuid);
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(h.answers().length, 1);
  assert.equal(h.prompts.length, 1);
});

test('an unconfirmed send beyond the one-hour window is held for reconciliation after restart', async (t) => {
  const h = setup(t, { persistent: true });
  assert(h.ask());
  await h.tick();
  const answer = '已发送但未收到回执的答复。';
  h.addMessage(h.prompts[0].marker + '\n' + answer + '\n[/飞书回复]');
  h.feishu.loseNextAck = true;
  await h.tick();
  assert.equal(h.attempts.length, 1);
  const key = h.attempts[0].uuid;
  assert.equal(h.storedAnswer(key).selected, answer);
  h.reopen();
  await h.tick(3_600_001);
  await h.tick();
  assert.equal(h.attempts.length, 1, 'the old UUID no longer protects a second external send');
  assert.deepEqual(
    { ...h.storedAnswer(key) },
    { outcome: 'needs_reconciliation', selected: answer },
  );
});

test('an unanswered request backs off to five minutes and drains new pages immediately', async (t) => {
  const h = setup(t, { pageSize: 1 });
  assert(h.ask());
  await h.tick(0);
  const firstRead = h.reads.length;
  await h.tick(5_000);
  assert.equal(h.reads.length, firstRead + 1, 'fresh questions are checked promptly');
  await h.tick(7_200_000);
  const idleReads = h.reads.length;
  h.addMessage('内部记录');
  h.addMessage(h.prompts[0].marker + '\n迟到的答复。\n[/飞书回复]');
  await h.tick(299_999);
  assert.equal(h.reads.length, idleReads, 'an old empty thread waits for the full backoff');
  await h.tick(1);
  assert.equal(h.reads.length, idleReads + 1);
  assert.deepEqual(h.answers(), [], 'the answer is on the second page');
  await h.tick(0);
  assert.equal(h.reads.length, idleReads + 2);
  const [firstPage, secondPage] = h.reads.slice(-2);
  assert.equal(secondPage.at, firstPage.at);
  assert.ok(secondPage.afterSeq > firstPage.afterSeq);
  assert.deepEqual(
    h.answers().map((n) => n.text),
    ['迟到的答复。'],
  );
});

test('lost acknowledgement followed by access revocation holds the original answer for reconciliation', async (t) => {
  const h = setup(t, { persistent: true });
  assert(h.ask());
  await h.tick();
  const answer = '待核对的原始答复。';
  h.addMessage(h.prompts[0].marker + '\n' + answer + '\n[/飞书回复]');
  h.feishu.loseNextAck = true;
  await h.tick();
  assert.equal(h.attempts.length, 1);
  const key = h.attempts[0].uuid;
  const sourceBefore = h.storedSource(key);
  h.denied.add('alice');
  await h.tick(10_000);
  h.reopen();
  await h.tick(10_000);
  assert.equal(h.attempts.length, 1);
  assert.deepEqual(
    { ...h.storedAnswer(key) },
    { outcome: 'needs_reconciliation', selected: answer },
  );
  assert.deepEqual(h.storedSource(key), {
    ...sourceBefore,
    reconciliationReason: 'ateam_http_403',
  });
});

test('revoked channel access suppresses a pending answer', async (t) => {
  const h = setup(t);
  assert(h.ask());
  await h.tick();
  h.addMessage(h.prompts[0].marker + '\n已撤权后的答复。\n[/飞书回复]');
  h.denied.add('alice');
  await h.tick();
  assert.deepEqual(h.answers(), []);
});
