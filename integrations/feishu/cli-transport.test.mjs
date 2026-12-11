import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BridgeFailure } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { acceptCliEvent, cliTransport, consumeCli } from './cli-transport.mjs';
import { readConfig, readLocalOrigin } from './config.mjs';
import { Journal } from './journal.mjs';

const appId = 'cli_000000000000000a',
  tenant = 'tenant_testing',
  bot = 'ou_bot',
  chat = 'oc_team';
const alice = 'ou_member_a',
  bob = 'ou_member_b';
const origin = 'http://127.0.0.1:20334';
function setup() {
  const binding = {
    workspaceId: 'workspace',
    channelId: 'channel',
    coordinatorId: 'agent',
    desktopLocation: '工作区 → 频道',
  };
  return {
    cliBinary: 'lark-cli',
    appId,
    tenantKey: tenant,
    botOpenId: bot,
    ateamOrigin: origin,
    actors: new Map([
      [alice, { userId: 'user-a' }],
      [bob, { userId: 'user-b' }],
    ]),
    groups: new Map([[chat, binding]]),
  };
}
function cliEvent(sender = alice, id = 'om_root', root) {
  return {
    type: 'im.message.receive_v1',
    chat_type: 'group',
    message_type: 'text',
    sender_type: 'user',
    chat_id: chat,
    sender_id: sender,
    message_id: id,
    root_id: root,
    reply_to: root,
    mentions: [{ key: '@_user_1', id: bot }],
    content: 'untrusted display text',
  };
}
function httpMessage(e) {
  return {
    chat_id: chat,
    message_id: e.message_id,
    msg_type: 'text',
    root_id: e.root_id,
    parent_id: e.root_id,
    sender: { id: e.sender_id, id_type: 'open_id', sender_type: 'user', tenant_key: tenant },
    mentions: [{ id: appId, id_type: 'app_id', tenant_key: tenant, key: '@_user_1' }],
    body: { content: JSON.stringify({ text: '@_user_1 accepted from source' }) },
  };
}
function fixture(config) {
  const roster = {
    chat_id: chat,
    bots: [{ app_id: appId, member_id: bot, tenant_key: tenant }],
    users: [alice, bob].map((member_id) => ({ member_id, tenant_key: tenant })),
  };
  const messages = new Map(),
    replies = [];
  const state = {
    offline: false,
    badProfile: false,
    chat: { chat_type: 'private', external: false, tenant_key: tenant },
  };
  const botData = (data) => ({ ok: true, identity: 'bot', data });
  async function run(_binary, args) {
    if (args.includes('show'))
      return { profile: 'pilot', appId: state.badProfile ? 'other' : config.appId };
    assert.deepEqual(args.slice(0, 2), ['--profile', 'pilot']);
    if (args.includes('status')) return { appId, identities: { bot: { verified: true } } };
    assert(args.includes('--as') && args.includes('bot'));
    if (args.includes('consume')) return botData({ decision: { status: 'ready' } });
    if (args.includes('+chat-members-list')) return botData(roster);
    if (args.includes('/open-apis/im/v1/chats/' + chat)) return botData(state.chat);
    if (args.includes('GET')) {
      if (state.offline) throw new BridgeFailure('temporarily_unavailable', true);
      return botData({
        items: [
          messages.get(
            args
              .find((v) => v.startsWith('/open-apis/'))
              .split('/')
              .at(-1),
          ),
        ],
      });
    }
    if (args.includes('+messages-reply')) {
      replies.push({
        inThread: args.includes('--reply-in-thread'),
        ...Object.fromEntries(
          ['--message-id', '--text', '--idempotency-key'].map((k) => [
            k,
            args[args.indexOf(k) + 1],
          ]),
        ),
      });
      return botData({ message_id: 'om_bot_reply' });
    }
    assert.fail('unexpected CLI call');
  }
  return { roster, run, messages, replies, state };
}

test('CLI pins the verified application and checks each configured member and tenant', async () => {
  const config = setup(),
    f = fixture(config),
    transport = await cliTransport(config, f.run);
  await transport.check();
  f.roster.users.pop();
  await assert.rejects(transport.check(), /member_not_found/);
  f.roster.bots[0].tenant_key = 'elsewhere';
  await assert.rejects(transport.check(), /group_bot_mismatch/);
  f.state.badProfile = true;
  await assert.rejects(cliTransport(config, f.run), /profile_mismatch/);
});

test('answer delivery verifies the requesting member and the full pilot audience before sending', async () => {
  const config = setup();
  const f = fixture(config);
  const transport = await cliTransport(config, f.run);
  const viewers = [];
  const answer = {
    chatId: chat,
    rootId: 'om_root',
    mainChatReplyTo: 'om_question',
    text: '答复',
    uuid: 'stable',
    openId: bob,
  };
  const verify = async (openId) => viewers.push(openId);
  let started = 0;
  const beforeSend = () => started++;
  await transport.reply(answer, verify, beforeSend);
  assert.equal(f.replies.length, 1);
  assert.equal(f.replies[0].inThread, false);
  assert.equal(f.replies[0]['--message-id'], 'om_question');
  assert.deepEqual(viewers, [alice]);
  const original = f.state.chat;
  for (const unsafe of [
    { ...original, chat_type: 'public' },
    { ...original, external: true },
    { ...original, tenant_key: 'other' },
    { chat_type: 'private' },
  ]) {
    f.state.chat = unsafe;
    await assert.rejects(transport.reply(answer, verify, beforeSend), {
      code: 'feishu_answer_group_not_private',
    });
  }
  f.state.chat = { ...original, agent_count: '1' };
  await assert.rejects(transport.reply(answer, verify, beforeSend), {
    code: 'feishu_answer_audience_changed',
  });
  f.state.chat = original;
  f.roster.agents = [{ member_id: 'ou_extra_agent' }];
  await assert.rejects(transport.reply(answer, verify, beforeSend), {
    code: 'feishu_answer_audience_changed',
  });
  delete f.roster.agents;
  await assert.rejects(
    transport.reply(
      answer,
      async () => {
        f.roster.users.push({ member_id: 'ou_joined_during_checks', tenant_key: tenant });
      },
      beforeSend,
    ),
    { code: 'feishu_answer_audience_changed' },
  );
  f.roster.users.pop();
  await assert.rejects(
    transport.reply(
      answer,
      async () => {
        throw new BridgeFailure('ateam_channel_membership_required');
      },
      beforeSend,
    ),
    { code: 'ateam_channel_membership_required' },
  );
  f.roster.users.pop();
  await assert.rejects(transport.reply(answer, verify, beforeSend), {
    code: 'feishu_answer_audience_changed',
  });
  f.roster.users.push({ member_id: 'ou_unknown', tenant_key: tenant });
  await assert.rejects(transport.reply({ ...answer, openId: alice }, verify, beforeSend), {
    code: 'feishu_answer_audience_changed',
  });
  f.roster.users.pop();
  f.roster.has_more = true;
  await assert.rejects(transport.reply({ ...answer, openId: alice }, verify, beforeSend), {
    code: 'lark_cli_roster_incomplete',
    retryable: true,
  });
  assert.equal(f.replies.length, 1);
  assert.equal(started, 1);
});

test('raw CLI deliveries survive restart, use the real sender and raw mentions, then reply once per status', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'feishu-cli-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'queue.db'),
    config = setup(),
    f = fixture(config),
    transport = await cliTransport(config, f.run);
  config.ateamOriginFile = join(directory, 'backend.url');
  const first = cliEvent(),
    second = cliEvent(bob, 'om_second', first.message_id);
  for (const event of [first, second]) f.messages.set(event.message_id, httpMessage(event));
  let now = 100,
    creates = 0,
    task;
  const writes = [];
  const ateam = {
    async authorize() {},
    async coordinator() {
      return 'first';
    },
    async send(actor, _binding, input) {
      writes.push({ actor: actor.userId, input });
      return 'ateam-' + writes.length;
    },
    async createTask(_actor, _binding, input) {
      creates++;
      task = {
        id: 't1',
        place: { kind: 'workspace', workspace_id: 'workspace', conversation_id: 'channel' },
        source_message_id: input.source_message_id,
        status: 'todo',
        task_number: 12,
      };
      return 't1';
    },
    async task() {
      return task;
    },
  };
  let journal = new Journal(path);
  let bridge;
  const make = () =>
    new FeishuBridge({ config, journal, ateam, feishu: transport, clock: () => now });
  try {
    bridge = make();
    assert.equal(acceptCliEvent(config, bridge, { ...first, chat_id: 'oc_other' }), false);
    assert.equal(acceptCliEvent(config, bridge, { ...first, mentions: [] }), false);
    assert.equal(acceptCliEvent(config, bridge, first), true);
    assert.equal(acceptCliEvent(config, bridge, second), true);
    assert(!journal.pending(now, 8)[0].payload.includes('untrusted display text'));
    f.state.offline = true;
    await bridge.runOnce();
    assert.equal(creates, 0);
    journal.close();
    journal = new Journal(path);
    config.ateamOrigin = 'http://127.0.0.1:20444';
    config.groups.get(chat).desktopLocation = '新位置 → 接入频道';
    bridge = make();
    f.state.offline = false;
    now += 1500;
    assert.equal(acceptCliEvent(config, bridge, first), false);
    await bridge.runOnce();
    await bridge.runOnce();
    assert.equal(creates, 1);
    assert.equal(writes[0].actor, 'user-a');
    assert.equal(writes.at(-1).actor, 'user-b');
    assert.equal(writes.at(-1).input.reply_to_message_id, 'ateam-1');
    assert.match(writes[0].input.content, /accepted from source/);
    assert.equal(f.replies.length, 1);
    assert.equal(f.replies[0]['--message-id'], first.message_id);
    assert.equal(f.replies[0].inThread, true);
    assert.match(f.replies[0]['--text'], /请在 Ateam 打开「新位置 → 接入频道」查看任务 #12。/);
    assert.match(f.replies[0]['--idempotency-key'], /^[a-f0-9-]{36}$/);
    task.status = 'done';
    now += 6000;
    await bridge.runOnce();
    await bridge.runOnce();
    assert.equal(f.replies.length, 2);
    assert.notEqual(f.replies[0]['--idempotency-key'], f.replies[1]['--idempotency-key']);
  } finally {
    journal.close();
  }
});

test('mismatched HTTP identity, tenant, mention or root cannot create tasks', async () => {
  for (const alter of [
    (msg) => {
      msg.chat_id = 'oc_other';
    },
    (msg) => {
      msg.sender.tenant_key = 'another';
    },
    (msg) => {
      msg.sender.id = bob;
    },
    (msg) => {
      msg.mentions[0].id = 'cli_other';
    },
    (msg) => {
      msg.root_id = 'om_other';
    },
    (msg) => {
      msg.deleted = true;
    },
  ]) {
    const config = setup(),
      f = fixture(config),
      transport = await cliTransport(config, f.run);
    const event = cliEvent(),
      msg = httpMessage(event);
    alter(msg);
    f.messages.set(event.message_id, msg);
    const journal = new Journal(':memory:');
    try {
      const errors = [];
      const bridge = new FeishuBridge({
        config,
        journal,
        ateam: {},
        feishu: transport,
        report: (_stage, code) => errors.push(code),
      });
      assert.equal(acceptCliEvent(config, bridge, event), true);
      await bridge.runOnce();
      assert.match(errors[0], /message_mismatch/);
      assert.equal(journal.pending(Date.now() + 30000, 1).length, 0);
      assert.equal(f.replies.length, 0);
    } finally {
      journal.close();
    }
  }
});

test('CLI reads private token and rotating loopback publisher, SDK compatibility remains', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-cfg-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const url = join(dir, 'origin'),
    token = join(dir, 'token'),
    file = join(dir, 'config.json');
  writeFileSync(url, origin, { mode: 0o600 });
  writeFileSync(token, 'test-account-session\n', { mode: 0o600 });
  const base = {
    transport: 'lark-cli',
    appId,
    ateamOriginFile: url,
    stateFile: join(dir, 'journal'),
    tenantKey: tenant,
    botOpenId: bot,
    groups: [{ chatId: chat, ...setup().groups.get(chat) }],
    users: [{ openId: alice, userId: 'a', tokenFile: token }],
  };
  const env = { ATEAM_FEISHU_CONFIG: file };
  writeFileSync(file, JSON.stringify(base));
  assert.equal(readConfig(env).actors.get(alice).token, 'test-account-session');
  for (const bad of [
    'http://example.com:6553',
    'http://127.0.0.1:6553/path',
    'https://127.0.0.1:22',
    'http://127.0.0.1',
    'http://127.0.0.1:65536',
  ]) {
    writeFileSync(url, bad);
    assert.throws(() => readLocalOrigin(url));
  }
  writeFileSync(url, 'http://[::1]:1234');
  assert.equal(readLocalOrigin(url), 'http://[::1]:1234');
  chmodSync(token, 0o640);
  assert.throws(() => readConfig(env));
  chmodSync(token, 0o600);
  const link = join(dir, 'link');
  symlinkSync(token, link);
  base.users[0].tokenFile = link;
  writeFileSync(file, JSON.stringify(base));
  assert.throws(() => readConfig(env));
  delete base.ateamOriginFile;
  delete base.appId;
  delete base.transport;
  base.ateamOrigin = origin;
  base.users[0] = { openId: alice, userId: 'a', tokenEnv: 'ATEAM_FEISHU_USER' };
  writeFileSync(file, JSON.stringify(base));
  const sdk = readConfig({
    ...env,
    ATEAM_FEISHU_APP_ID: appId,
    ATEAM_FEISHU_APP_SECRET: 'fixture',
    ATEAM_FEISHU_USER: 'fixture',
  });
  assert.equal(sdk.transport, 'sdk');
  assert.equal(sdk.appSecret, 'fixture');
});

test('CLI reconnects after an interrupted subscription and shuts down its own subscriber on EOF', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-supervisor-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = join(dir, 'cli.mjs'),
    flag = join(dir, 'started');
  writeFileSync(
    fixture,
    `import {existsSync,writeFileSync} from 'node:fs';
    const flag=process.argv[2];
    if(!existsSync(flag)){writeFileSync(flag,'started');process.exit(4);}
    console.error('[event] ready event_key=im.message.receive_v1');console.log(JSON.stringify({live:true}));
    process.stdin.resume();process.stdin.once('end',()=>process.exit(0));`,
  );
  const lifetime = new AbortController(),
    logs = [],
    events = [];
  const alarm = setTimeout(() => lifetime.abort(), 7000);
  try {
    await consumeCli(
      { cliBinary: process.execPath },
      { command: () => [fixture, flag] },
      (event) => {
        events.push(event);
        lifetime.abort();
      },
      lifetime.signal,
      (s) => logs.push(s),
    );
  } finally {
    clearTimeout(alarm);
  }
  assert(logs.some((s) => s.includes('重新连接')));
  assert(logs.some((s) => s.includes('已就绪')));
  assert.deepEqual(events, [{ live: true }]);
});

test(
  'production entry point performs read-only preflight and exits when the desktop publisher rotates',
  { timeout: 20000 },
  async (t) => {
    const { createServer } = await import('node:http');
    const { spawn, execFile } = await import('node:child_process');
    const { once } = await import('node:events');
    const { promisify } = await import('node:util');
    const { fileURLToPath } = await import('node:url');
    const { existsSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'feishu-entrypoint-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cfg = join(dir, 'config.json'),
      endpoint = join(dir, 'endpoint'),
      cli = join(dir, 'cli'),
      state = join(dir, 'state.sqlite');
    const server = createServer((req, res) => {
      assert.equal(req.headers.authorization, 'Bearer test-bearer');
      if (req.method === 'GET' && req.url === '/api/me') res.end(JSON.stringify({ id: 'member' }));
      else if (req.method === 'POST' && req.url === '/api/tasks/from-message') {
        res.writeHead(422);
        res.end('{}');
      } else {
        res.writeHead(404);
        res.end('{}');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    writeFileSync(endpoint, 'http://127.0.0.1:' + server.address().port, { mode: 0o600 });
    writeFileSync(
      cfg,
      JSON.stringify({
        transport: 'lark-cli',
        appId,
        ateamOriginFile: endpoint,
        stateFile: state,
        tenantKey: tenant,
        botOpenId: bot,
        groups: [{ chatId: chat, ...setup().groups.get(chat) }],
        users: [{ openId: alice, userId: 'member', tokenEnv: 'ATEAM_FEISHU_TEST_TOKEN' }],
      }),
    );
    writeFileSync(
      cli,
      `#!${process.execPath}
const argv=process.argv.slice(2);
if(process.env.ATEAM_FEISHU_TEST_TOKEN)process.exit(1);
const out=data=>console.log(JSON.stringify(data));
const bot=data=>out({ok:true,identity:'bot',data});
if(argv.includes('show'))out({appId:${JSON.stringify(appId)},profile:'test'});
else if(argv.includes('status'))out({appId:${JSON.stringify(appId)},identities:{bot:{verified:true}}});
else if(argv.includes('+chat-members-list'))bot({chat_id:${JSON.stringify(chat)},bots:[{member_id:${JSON.stringify(bot)},app_id:${JSON.stringify(appId)},tenant_key:${JSON.stringify(tenant)}}],users:[{member_id:${JSON.stringify(alice)},tenant_key:${JSON.stringify(tenant)}}]});
else if(argv.includes('--dry-run'))bot({decision:{status:'ready'}});
else if(argv.includes('consume')){console.error('[event] ready event_key=im.message.receive_v1');process.stdin.resume();}
else process.exit(2);`,
      { mode: 0o700 },
    );
    const main = fileURLToPath(new URL('./main.mjs', import.meta.url)),
      env = {
        ...process.env,
        ATEAM_FEISHU_CONFIG: cfg,
        ATEAM_FEISHU_CLI: cli,
        ATEAM_FEISHU_TEST_TOKEN: 'test-bearer',
      };
    delete env.ATEAM_FEISHU_APP_SECRET;
    const result = await promisify(execFile)(process.execPath, [main, '--check'], { env });
    assert.match(result.stdout, /已验证飞书 CLI/);
    assert(!existsSync(state));
    const child = spawn(process.execPath, [main], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    const closed = once(child, 'close');
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (chunk) => {
        if (chunk.toString().includes('订阅已就绪')) resolve();
      });
      child.once('exit', () => reject(Error('child exited before ready')));
    });
    writeFileSync(endpoint, 'http://127.0.0.1:12345');
    assert.equal((await closed)[0], 1);
    assert.match(stderr, /本地 Ateam 服务地址已变更/);
  },
);

test('a departed user cannot block another member at startup, and partial rosters retry only the unverified member', async () => {
  const config = setup(),
    f = fixture(config),
    transport = await cliTransport(config, f.run);
  f.roster.users = f.roster.users.filter((m) => m.member_id === alice);
  await transport.check({ verifyBindings: false });
  await assert.rejects(
    transport.check(),
    (error) => error.code === 'lark_cli_member_not_found' && !error.retryable,
  );
  const actual = cliEvent(alice);
  f.messages.set(actual.message_id, httpMessage(actual));
  const aliceRef = { chatId: chat, openId: alice, lookupId: actual.message_id };
  const bobRef = { ...aliceRef, openId: bob };
  assert.equal((await transport.lookup(aliceRef)).sender.sender_id.open_id, alice);
  await assert.rejects(
    transport.lookup(bobRef),
    (error) => error.code === 'lark_cli_member_not_found' && !error.retryable,
  );
  f.roster.truncations = [{ type: 'user' }];
  await assert.rejects(
    transport.check(),
    (error) => error.code === 'lark_cli_roster_incomplete' && error.retryable,
  );
  await assert.rejects(
    transport.lookup(bobRef),
    (error) => error.code === 'lark_cli_roster_incomplete' && error.retryable,
  );
  assert.equal((await transport.lookup(aliceRef)).sender.sender_id.open_id, alice);
});
