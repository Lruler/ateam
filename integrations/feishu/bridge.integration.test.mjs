import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ateamClient } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { Journal } from './journal.mjs';

const origin = process.env.ATEAM_FEISHU_TEST_ORIGIN;
if (!origin || !/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(origin)) {
  throw new Error('ATEAM_FEISHU_TEST_ORIGIN must point to an isolated Ateam loopback test server');
}
const daemon =
  process.env.ATEAM_FEISHU_TEST_DAEMON ??
  fileURLToPath(new URL('../../packages/ateam-daemon/dist/daemon.js', import.meta.url));

async function request(
  path,
  { actor, body, headers, method = body === undefined ? 'GET' : 'POST' } = {},
) {
  const result = await fetch(origin + path, {
    method,
    headers: {
      ...(actor ? { authorization: 'Bearer ' + actor.token } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  return { status: result.status, data: await result.json() };
}

async function expectStatus(path, options, status = 200) {
  const response = await request(path, options);
  assert.equal(
    response.status,
    status,
    path +
      ': ' +
      JSON.stringify(response.data?.error ?? response.data?.code ?? 'unexpected status'),
  );
  return response.data;
}

async function user(name) {
  const signed = await expectStatus('/auth/signup', {
    body: { email: name + '@example.test', name, password: 'isolated-test-password' },
  });
  assert.equal(typeof signed.user_token, 'string');
  return { userId: signed.user.id, token: signed.user_token };
}

async function agent(t, actor, name, fixtureDir, sessionScope) {
  const host = await expectStatus('/api/hosts', { actor, body: {} });
  const root = await mkdtemp(join(tmpdir(), 'ateam-feishu-host-'));
  const child = spawn(
    process.execPath,
    [
      daemon,
      'connect',
      '--server-url',
      origin,
      '--connect-token-env',
      'ATEAM_FEISHU_TEST_CONNECT_TOKEN',
      '--data-root',
      root,
      '--foreground',
      '--quiet',
    ],
    {
      stdio: 'ignore',
      env: {
        PATH: [fixtureDir, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
        ATEAM_DATA_DIR: root,
        ATEAM_FEISHU_TEST_CONNECT_TOKEN: host.connect_token,
      },
    },
  );
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    await rm(root, { force: true, recursive: true });
  });
  let available = false;
  for (let attempt = 0; attempt < 30 && !available; attempt++) {
    if (child.exitCode !== null)
      throw new Error('Isolated daemon exited with code ' + child.exitCode);
    const status = await expectStatus('/api/hosts/' + host.host_id + '/status', { actor });
    available = status.availability === 'available';
    if (!available) await delay(300);
  }
  assert(available, 'Isolated daemon failed to attach');
  await expectStatus('/api/hosts/' + host.host_id, {
    actor,
    method: 'PATCH',
    body: { display_label: name },
  });
  const response = await request('/api/agents', {
    actor,
    headers: { 'idempotency-key': name },
    body: {
      name,
      host_id: host.host_id,
      runtime: 'claude',
      ...(sessionScope && { session_scope: sessionScope }),
    },
  });
  assert(
    [200, 201].includes(response.status),
    'create agent: ' + JSON.stringify(response.data?.error ?? response.data?.code),
  );
  const created = response.data.agent ?? response.data;
  assert.equal(typeof created.id, 'string');
  return { id: created.id, hostId: host.host_id };
}

test('real Ateam CLI relays progress and a Markdown result to the same Feishu P2P request', async (t) => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 9);
  const owner = await user('private-reply-' + suffix);
  const fixtureDir = await mkdtemp(join(tmpdir(), 'ateam-private-reply-'));
  t.after(() => rm(fixtureDir, { recursive: true, force: true }));
  const executable = join(fixtureDir, 'claude');
  await copyFile(new URL('./claude.fixture.cjs', import.meta.url), executable);
  await chmod(executable, 0o700);
  const log = join(fixtureDir, 'runtime.jsonl');
  await writeFile(log, '');
  await writeFile(
    join(fixtureDir, 'fixture.json'),
    JSON.stringify({ origin, cli: join(dirname(daemon), 'cli.js'), log }),
  );
  const bot = await agent(t, owner, 'personal-' + suffix, fixtureDir, 'agent');
  await expectStatus(
    '/api/agents/' + bot.id + '/direct-messages',
    {
      actor: owner,
      body: { client_message_id: randomUUID(), content: 'Open the isolated Ateam direct pair' },
    },
    201,
  );
  const pairs = await expectStatus('/api/direct-pairs', { actor: owner });
  const pair = pairs.direct_pairs.find((entry) => entry.counterpart.id === bot.id);
  assert(pair && !pair.read_only);
  const config = {
    appId: 'cli_0123456789abcdef',
    tenantKey: 'private-fixture',
    ateamOrigin: origin,
    botOpenId: 'ou_bot',
    quotedAnswers: true,
    groups: new Map(),
    personalChat: {
      workspaceId: null,
      channelId: pair.conversation_id,
      coordinatorId: bot.id,
      relayAgentAnswers: true,
    },
    actors: new Map([['ou_owner', owner]]),
  };
  let now = Date.now();
  const replies = [];
  const journal = new Journal(':memory:');
  t.after(() => journal.close());
  const bridge = new FeishuBridge({
    config,
    journal,
    ateam: ateamClient(origin),
    clock: () => now,
    feishu: {
      async reply(payload, authorize, beforeSend) {
        await authorize(payload.openId);
        beforeSend();
        replies.push(payload);
      },
    },
  });
  const event = {
    app_id: config.appId,
    tenant_key: config.tenantKey,
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_owner' } },
    message: {
      chat_id: 'oc_private_quote',
      chat_type: 'p2p',
      message_id: 'om_private_question',
      message_type: 'text',
      content: JSON.stringify({ text: 'Return the rich answer from the fixture' }),
    },
  };
  assert.equal(bridge.receive(event), true);
  assert.equal(bridge.receive(event), false);
  for (let i = 0; i < 40 && replies.length < 2; i++) {
    await bridge.runOnce();
    now += 5000;
    if (replies.length < 2) await delay(180);
  }
  await bridge.runOnce();
  assert.equal(replies.length, 2, await readFile(log, 'utf8'));
  assert.notEqual(replies[0].uuid, replies[1].uuid);
  assert.deepEqual(replies.map((reply) => reply.text), ['Checking the configuration.', '## Answer\n\n**391**']);
  for (const reply of replies) {
    assert.equal(reply.chatId, 'oc_private_quote');
    assert.equal(reply.rootId, 'om_private_question');
    assert.equal(reply.markdown, true);
  }
  const history = await expectStatus('/api/channels/' + pair.conversation_id + '/messages', {
    actor: owner,
  });
  const prompt = history.messages.find((message) =>
    message.content.includes('Return the rich answer'),
  );
  assert(prompt);
  for (const delivered of replies) {
    const reply = history.messages.find((message) => message.content === delivered.text);
    assert(reply);
    assert.equal(reply.metadata.quote.message_id, prompt.id);
    assert.equal(reply.from_agent_id, bot.id);
  }
});

test('real Ateam backend deduplicates Feishu tasks and reports a two-member handoff', async (t) => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 9);
  const alice = await user('bridge-a-' + suffix);
  const bob = await user('bridge-b-' + suffix);
  const stranger = await user('bridge-x-' + suffix);
  const fixtureDir = await mkdtemp(join(tmpdir(), 'ateam-feishu-fixture-'));
  t.after(() => rm(fixtureDir, { recursive: true, force: true }));
  const executable = join(fixtureDir, 'claude');
  await copyFile(new URL('./claude.fixture.cjs', import.meta.url), executable);
  await chmod(executable, 0o700);
  const runtimeLog = join(fixtureDir, 'runtime.jsonl');
  const settingsPath = join(fixtureDir, 'fixture.json');
  const settings = { origin, cli: join(dirname(daemon), 'cli.js'), log: runtimeLog };
  await writeFile(runtimeLog, '');
  await writeFile(settingsPath, JSON.stringify(settings));
  const front = await agent(t, alice, 'frontend-' + suffix, fixtureDir);
  const qaName = 'tester-' + suffix;
  const qa = await agent(t, bob, qaName, fixtureDir);
  assert.notEqual(front.hostId, qa.hostId);
  const workspaceResult = await request('/api/workspaces', {
    actor: alice,
    body: {
      name: '飞书验收-' + suffix,
      member_user_ids: [bob.userId],
      member_agent_ids: [front.id],
    },
  });
  assert(
    [200, 201].includes(workspaceResult.status),
    'create workspace: ' +
      JSON.stringify(workspaceResult.data?.error ?? workspaceResult.data?.code),
  );
  const workspaceId = workspaceResult.data.workspace.id;
  const channelId = workspaceResult.data.onboarding_channel_id;
  await expectStatus(
    '/api/workspaces/' + workspaceId + '/members',
    {
      actor: bob,
      body: { kind: 'agent', agent_id: qa.id },
    },
    201,
  );
  await expectStatus('/api/conversations/' + channelId + '/members', {
    actor: bob,
    body: { kind: 'agent', agent_id: qa.id },
  });
  await writeFile(
    settingsPath + '.tmp',
    JSON.stringify({
      ...settings,
      workspaceId,
      frontId: front.id,
      qaId: qa.id,
      qaName,
    }),
  );
  await rename(settingsPath + '.tmp', settingsPath);

  const appId = 'cli_0123456789abcdef';
  const tenantKey = 'tenant-e2e';
  const botOpenId = 'ou_ateam';
  const config = {
    appId,
    tenantKey,
    botOpenId,
    ateamOrigin: origin,
    taskLinkOrigin: null,
    actors: new Map([
      ['ou_alice', alice],
      ['ou_bob', bob],
      ['ou_stranger', stranger],
    ]),
    groups: new Map([['oc_demo', { workspaceId, channelId, coordinatorId: front.id }]]),
  };
  function event(messageId, sender, value, root = null) {
    return {
      app_id: appId,
      tenant_key: tenantKey,
      sender: { sender_type: 'user', sender_id: { open_id: sender } },
      message: {
        chat_type: 'group',
        chat_id: 'oc_demo',
        message_id: messageId,
        message_type: 'text',
        ...(root ? { root_id: root, parent_id: root } : {}),
        content: JSON.stringify({ text: '@_user_1 ' + value }),
        mentions: [{ key: '@_user_1', id: { open_id: botOpenId } }],
      },
    };
  }
  const notices = [];
  const refusals = [];
  const ateam = ateamClient(origin);
  await ateam.assertCompatible(alice);
  const journal = new Journal(':memory:');
  let now = Date.now();
  const bridge = new FeishuBridge({
    config,
    ateam,
    journal,
    clock: () => now,
    report(stage, code) {
      refusals.push({ stage, code });
    },
    feishu: {
      async reply(notice) {
        notices.push(notice);
      },
    },
  });
  try {
    const root = event('om_email', 'ou_alice', '注册表单校验\n需验证空值和格式');
    assert(bridge.receive(root));
    assert.equal(bridge.receive(root), false);
    assert(bridge.receive(event('om_forbidden', 'ou_stranger', '尝试直接派发')));
    await bridge.runOnce();

    assert.equal(notices.length, 1, JSON.stringify(refusals));
    assert.equal(notices[0].rootId, 'om_email');
    const item = journal.dueTopics(now + 6000, 10)[0];
    assert(item.ready && item.taskId && item.messageId);
    assert(
      refusals.some(
        ({ code }) =>
          code === 'ateam_http_403' ||
          code === 'ateam_channel_membership_required' ||
          code === 'ateam_http_404',
      ),
    );

    const detail = await ateam.task(bob, item.taskId);
    assert.equal(detail.source_message_id, item.messageId);
    assert.equal(detail.creator.id, alice.userId);
    const body = { title: '重复创建', body: '', source_message_id: item.messageId };
    const bound = await Promise.all([
      ateam.createTask(alice, config.groups.get('oc_demo'), body),
      ateam.createTask(bob, config.groups.get('oc_demo'), body),
    ]);
    assert.deepEqual(bound, [item.taskId, item.taskId]);

    assert(bridge.receive(event('om_reply', 'ou_bob', '补充后端错误码', 'om_email')));
    await bridge.runOnce();
    const thread = await expectStatus(
      '/api/channels/' + channelId + '/messages?thread_root_id=' + item.messageId,
      { actor: bob },
    );
    assert(
      thread.messages.some(
        (message) => message.from_user_id === bob.userId && message.content.includes('后端错误码'),
      ),
    );
    assert(thread.messages.some((message) => message.content.includes('<ateam://agent/frontend-')));

    let completed = false;
    let fixtureLog = '';
    for (let attempt = 0; attempt < 60 && !completed; attempt++) {
      const thread = await expectStatus(
        '/api/channels/' + channelId + '/messages?thread_root_id=' + item.messageId,
        { actor: alice },
      );
      completed = thread.messages.some(
        (message) => message.from_agent_id === qa.id && message.content === '测试复核结果已记录。',
      );
      fixtureLog = await readFile(runtimeLog, 'utf8');
      if (!completed && !fixtureLog.includes('"error":true')) await delay(350);
      else break;
    }
    assert(completed, fixtureLog || 'No test runtime received the task');
    const handoff = await ateam.task(alice, item.taskId);
    assert.equal(handoff.assignee.id, qa.id);
    assert.equal(handoff.status, 'in_review');
    assert(fixtureLog.includes('"id":"' + front.id + '","received":true'));
    assert(fixtureLog.includes('"id":"' + qa.id + '","received":true'));
    now += 6000;
    await bridge.runOnce();
    assert.equal(notices.length, 2);
    assert(
      notices.every(
        (notice) =>
          notice.rootId === 'om_email' && !/邮箱|frontend|tester|错误码/.test(notice.text),
      ),
    );

    const sourceless = {
      title: '频道内普通任务',
      conversation_id: channelId,
      source_message_id: null,
    };
    await expectStatus('/api/tasks/from-message', { actor: alice, body: sourceless }, 422);
    await expectStatus('/api/tasks', { actor: alice, body: sourceless }, 201);
  } finally {
    journal.close();
  }
});
