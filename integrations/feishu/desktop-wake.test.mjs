import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { test } from 'node:test';
import { BridgeFailure } from './ateam-client.mjs';
import { Journal } from './journal.mjs';
import { desktopWake, DesktopWakeBridge, portRefused } from './desktop-wake.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ateam-wake-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'Test.app');
  mkdirSync(app);
  const config = {
    transport: 'lark-cli',
    ateamOrigin: 'http://127.0.0.1:43210',
    ateamOriginFile: join(dir, 'endpoint'),
    appId: 'cli_0000000000000000',
    tenantKey: 'tenant',
    botOpenId: 'ou_bot',
    groups: new Map([
      ['oc_test', { workspaceId: 'workspace', channelId: 'channel', coordinatorId: 'agent' }],
    ]),
    actors: new Map([['ou_member', { userId: 'member', token: 'fixture' }]]),
  };
  writeFileSync(config.ateamOriginFile, config.ateamOrigin, { mode: 0o600 });
  const state = { now: 8000000, running: false, refused: true, opens: [], probes: 0 };
  const options = {
    platform: 'darwin',
    identify: async () => 'internal.maestro.desktop',
    running: async () => state.running,
    probe: async () => {
      state.probes++;
      return state.refused;
    },
    clock: () => state.now,
    launch: async (path) => state.opens.push(path),
    log: () => {},
  };
  return { config, app, state, options, path: join(dir, 'queue.sqlite') };
}

test('desktop wake is opt-in and restricted to the local CLI deployment and expected bundle', async (t) => {
  const { app, config, options } = fixture(t);
  assert.equal(await desktopWake(config, undefined, options), null);
  await assert.rejects(
    desktopWake(config, app, { ...options, platform: 'linux' }),
    /macos_local_cli/,
  );
  await assert.rejects(
    desktopWake({ ...config, ateamOriginFile: undefined }, app, options),
    /macos_local_cli/,
  );
  await assert.rejects(
    desktopWake({ ...config, transport: 'sdk' }, app, options),
    /macos_local_cli/,
  );
  await assert.rejects(
    desktopWake(config, app, { ...options, identify: async () => 'unrelated.bundle' }),
    /invalid_app/,
  );
});

test('malformed, exposed or symlinked publishers are never interpreted as an offline desktop', async (t) => {
  const { app, config, options, state, path } = fixture(t);
  const { chmodSync, symlinkSync } = await import('node:fs');
  const wake = await desktopWake(config, app, options);
  const journal = new Journal(path);
  try {
    writeFileSync(config.ateamOriginFile, 'https://outside.invalid');
    await assert.rejects(wake.afterInboundFailure(journal, 'bad-url'));
    writeFileSync(config.ateamOriginFile, config.ateamOrigin);
    chmodSync(config.ateamOriginFile, 0o644);
    await assert.rejects(wake.afterInboundFailure(journal, 'permissions'));
    rmSync(config.ateamOriginFile);
    symlinkSync(config.ateamOriginFile + '-missing', config.ateamOriginFile);
    await assert.rejects(wake.afterInboundFailure(journal, 'symlink'));
    assert.equal(state.probes, 0);
    assert.deepEqual(state.opens, []);
  } finally {
    journal.close();
  }
});

test('auth failures, idle progress and a mismatched or unmentioned human message do not wake the desktop', async (t) => {
  const { app, config, options, state, path } = fixture(t);
  const wake = await desktopWake(config, app, options);
  const journal = new Journal(path);
  t.after(() => journal.close());
  const ateam = {
    async authorize() {
      throw new BridgeFailure('ateam_session_required', true);
    },
  };
  const bridge = new DesktopWakeBridge(
    {
      config,
      journal,
      ateam,
      feishu: {
        lookup: async () => ({
          app_id: config.appId,
          tenant_key: config.tenantKey,
          sender: { sender_type: 'user', sender_id: { open_id: 'ou_member' } },
          message: {
            message_id: 'om_a',
            chat_id: 'oc_test',
            chat_type: 'group',
            message_type: 'text',
            content: '{"text":"no mention"}',
            mentions: [],
          },
        }),
      },
    },
    wake,
  );
  await bridge.runOnce();
  const bad = { openId: 'ou_member', chatId: 'oc_test', messageId: 'om_a', rootId: 'om_a' };
  assert(bridge.receiveReference(bad));
  await bridge.runOnce();
  assert.equal(state.probes, 0);
  const source = bridge.source('oc_test', 'ou_member', 'om_b', 'om_b');
  source.text = 'verified text';
  await assert.rejects(bridge.process(source), /ateam_session_required/);
  ateam.authorize = async () => {
    throw new BridgeFailure('ateam_connection_failed', true);
  };
  await assert.rejects(
    bridge.publishProgress({ ...source, ready: true }),
    /ateam_connection_failed/,
  );
  assert.equal(state.probes, 0);
  await assert.rejects(bridge.process(source), /ateam_connection_failed/);
  assert.equal(state.opens.length, 1);
});

test('one launch serves a burst across restarts and neither a live control plane nor a running app is opened', async (t) => {
  const { app, config, options, state, path } = fixture(t);
  const wake = await desktopWake(config, app, options);
  let journal = new Journal(path);
  try {
    state.refused = false;
    await wake.afterInboundFailure(journal, 'first');
    assert.equal(state.opens.length, 0);
    state.refused = true;
    state.running = true;
    await wake.afterInboundFailure(journal, 'first');
    assert.equal(state.opens.length, 0);
    state.running = false;
    await wake.afterInboundFailure(journal, 'first');
    await wake.afterInboundFailure(journal, 'second');
    assert.equal(state.opens.length, 1);
    journal.close();
    journal = new Journal(path);
    state.now += 61_000;
    await wake.afterInboundFailure(journal, 'first');
    await wake.afterInboundFailure(journal, 'second');
    assert.equal(state.opens.length, 1);
    writeFileSync(config.ateamOriginFile, 'http://127.0.0.1:54321');
    await wake.afterInboundFailure(journal, 'third');
    assert.equal(state.opens.length, 1);
    writeFileSync(config.ateamOriginFile, config.ateamOrigin);
    await wake.afterInboundFailure(journal, 'third');
    assert.equal(state.opens.length, 2);
  } finally {
    journal.close();
  }
});

test('loopback probe distinguishes a listening control plane from ECONNREFUSED without sending credentials', async () => {
  const server = createServer((socket) => socket.end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    assert.equal(await portRefused(origin), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(await portRefused(origin), true);
});

test(
  'macOS entrypoint subscribes while offline, wakes on verified ingress after unpublication, and authenticates only after republication',
  { skip: process.platform !== 'darwin', timeout: 15_000 },
  async (t) => {
    const { spawn, execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { fileURLToPath } = await import('node:url');
    const { app, config, path } = fixture(t);
    const dir = join(app, '..'),
      plistDir = join(app, 'Contents'),
      cli = join(dir, 'lark-test-cli');
    const reserve = createServer();
    reserve.listen(0, '127.0.0.1');
    await once(reserve, 'listening');
    const port = reserve.address().port;
    await new Promise((resolve) => reserve.close(resolve));
    writeFileSync(config.ateamOriginFile, 'http://127.0.0.1:' + port);
    mkdirSync(plistDir);
    writeFileSync(
      join(plistDir, 'Info.plist'),
      '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>internal.maestro.desktop</string></dict></plist>',
    );
    writeFileSync(
      cli,
      `#!${process.execPath}
const args=process.argv.slice(2), appId=${JSON.stringify(config.appId)}, print=data=>console.log(JSON.stringify(data));
if(args.includes('show'))print({appId,profile:'test'});
else if(args.includes('status'))print({appId,identities:{bot:{verified:true}}});
else if(args.includes('--dry-run'))print({ok:true,identity:'bot',data:{decision:{status:'ready'}}});
else if(args.includes('consume')){process.stdin.resume();console.error('[event] ready event_key=im.message.receive_v1');}
else process.exit(1);`,
      { mode: 0o700 },
    );
    const cfg = join(dir, 'config.json');
    writeFileSync(
      cfg,
      JSON.stringify({
        transport: 'lark-cli',
        appId: config.appId,
        tenantKey: config.tenantKey,
        botOpenId: config.botOpenId,
        stateFile: path,
        ateamOriginFile: config.ateamOriginFile,
        groups: [{ chatId: 'oc_test', ...config.groups.get('oc_test') }],
        users: [{ openId: 'ou_member', userId: 'member', tokenEnv: 'ATEAM_FEISHU_TEST_MEMBER' }],
      }),
    );
    const main = fileURLToPath(new URL('./main.mjs', import.meta.url));
    const env = {
      ...process.env,
      ATEAM_FEISHU_CONFIG: cfg,
      ATEAM_FEISHU_WAKE_APP: app,
      ATEAM_FEISHU_TEST_MEMBER: 'fixture',
      ATEAM_FEISHU_CLI: cli,
    };
    await assert.rejects(
      promisify(execFile)(process.execPath, [main, '--check'], { env }),
      (e) => e.code === 1 && e.stderr.includes('ateam_connection_failed'),
    );
    const child = spawn(process.execPath, [main], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    const closed = once(child, 'close');
    let stdout = '';
    await new Promise((resolve, reject) => {
      child.once('exit', () => reject(Error('entrypoint exited before subscription became ready')));
      child.stdout.on('data', (data) => {
        stdout += data;
        if (stdout.includes('订阅已就绪')) resolve();
      });
    });
    child.kill('SIGTERM');
    assert.equal((await closed)[0], 0);
    assert.match(stdout, /已离线/);
    assert.doesNotMatch(stdout, /唤起 Ateam/);
    const journal = new Journal(path);
    try {
      assert.deepEqual(journal.pending(Date.now(), 1), []);
      assert.equal(
        journal.db
          .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='desktop_wakes'")
          .get().n,
        0,
      );
    } finally {
      journal.close();
    }
    // A clean desktop shutdown deletes the publisher. Boot a fresh bridge against the
    // real missing file, deliver a CLI event and intercept only the macOS launcher.
    const { existsSync, readFileSync } = await import('node:fs');
    const { setTimeout: sleep } = await import('node:timers/promises');
    const { createServer: httpServer } = await import('node:http');
    const trigger = join(dir, 'deliver'),
      opened = join(dir, 'opened'),
      attemptedFetch = join(dir, 'fetches'),
      preload = join(dir, 'fake-launch.mjs');
    rmSync(config.ateamOriginFile);
    writeFileSync(
      preload,
      `
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      import {promisify} from 'node:util';
      import {appendFileSync} from 'node:fs';
      const original=cp.execFile, run=promisify(original);
      function execFile(...args){return original(...args);}
      execFile[promisify.custom]=async(command,args,options)=>{
        if(command==='/usr/bin/lsappinfo')return {stdout:'',stderr:''};
        if(command==='/usr/bin/open'){
          appendFileSync(${JSON.stringify(opened)},JSON.stringify(args));
          return {stdout:'',stderr:''};
        }
        return run(command,args,options);
      };
      cp.execFile=execFile;syncBuiltinESMExports();
      const request=globalThis.fetch;
      globalThis.fetch=(url,...args)=>{
        appendFileSync(${JSON.stringify(attemptedFetch)},String(url)+'\\n');
        return request(url,...args);
      };
    `,
    );
    const message = {
      type: 'im.message.receive_v1',
      chat_type: 'group',
      message_type: 'text',
      sender_type: 'user',
      chat_id: 'oc_test',
      sender_id: 'ou_member',
      message_id: 'om_verified',
      mentions: [{ id: config.botOpenId, key: '@_user_1' }],
    };
    const roster = {
      chat_id: 'oc_test',
      bots: [{ app_id: config.appId, member_id: config.botOpenId, tenant_key: config.tenantKey }],
      users: [{ member_id: 'ou_member', tenant_key: config.tenantKey }],
    };
    const httpMessage = {
      message_id: message.message_id,
      chat_id: message.chat_id,
      msg_type: 'text',
      sender: {
        id: 'ou_member',
        id_type: 'open_id',
        sender_type: 'user',
        tenant_key: config.tenantKey,
      },
      mentions: [
        { key: '@_user_1', id: config.appId, id_type: 'app_id', tenant_key: config.tenantKey },
      ],
      body: { content: JSON.stringify({ text: '@_user_1 check this task' }) },
    };
    writeFileSync(
      cli,
      `#!${process.execPath}
      const argv=process.argv.slice(2), appId=${JSON.stringify(config.appId)},out=data=>console.log(JSON.stringify(data));
      const bot=data=>out({ok:true,identity:'bot',data});
      if(argv.includes('show'))out({appId,profile:'test'});
      else if(argv.includes('status'))out({appId,identities:{bot:{verified:true}}});
      else if(argv.includes('--dry-run'))bot({decision:{status:'ready'}});
      else if(argv.includes('+chat-members-list'))bot(${JSON.stringify(roster)});
      else if(argv.includes('GET'))bot({items:[${JSON.stringify(httpMessage)}]});
      else if(argv.includes('consume')){
        console.error('[event] ready event_key=im.message.receive_v1');
        process.stdin.resume();process.stdin.on('end',()=>process.exit(0));
        const timer=setInterval(()=>{if(require('node:fs').existsSync(${JSON.stringify(trigger)})){
          clearInterval(timer);out(${JSON.stringify(message)});
        }},20);
      } else process.exit(1);`,
    );
    const runner = spawn(process.execPath, ['--import', preload, main], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => runner.kill());
    const offlineExited = once(runner, 'close');
    let output = '';
    runner.stdout.on('data', (bytes) => (output += bytes));
    async function until(condition) {
      for (let i = 0; i < 200; i++) {
        if (condition()) return;
        await sleep(25);
      }
      assert.fail('condition not reached: ' + output);
    }
    await until(() => output.includes('订阅已就绪'));
    assert(!existsSync(opened));
    assert(!existsSync(attemptedFetch));
    writeFileSync(trigger, 'test');
    await until(() => existsSync(opened));
    assert.deepEqual(JSON.parse(readFileSync(opened)), [
      '-g',
      '-j',
      '-a',
      (await import('node:fs')).realpathSync(app),
    ]);
    assert(!existsSync(attemptedFetch), 'no request, including auth, before publication');
    const requests = [];
    const service = httpServer((req, res) => {
      requests.push([req.url, req.headers.authorization]);
      if (req.url === '/api/me') res.end('{"id":"member"}');
      else {
        res.writeHead(422);
        res.end('{}');
      }
    });
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    try {
      writeFileSync(config.ateamOriginFile, 'http://127.0.0.1:' + service.address().port, {
        mode: 0o600,
      });
      assert.equal((await offlineExited)[0], 1);
      assert.deepEqual(requests, []);
      await promisify(execFile)(process.execPath, [main, '--check'], { env });
      assert.deepEqual(requests, [
        ['/api/me', 'Bearer fixture'],
        ['/api/tasks/from-message', 'Bearer fixture'],
      ]);
    } finally {
      await new Promise((resolve) => service.close(resolve));
    }
    const replay = new Journal(path);
    try {
      const verified = JSON.parse(replay.pending(Date.now() + 60000, 1)[0].payload);
      assert.equal(verified.text, 'check this task');
      assert.equal(verified.rootId, message.message_id);
    } finally {
      replay.close();
    }
  },
);
