import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { BridgeFailure } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { readLocalOrigin } from './config.mjs';

const exec = promisify(execFile);
const bundleId = 'internal.maestro.desktop';
const cooldown = 60_000;
const toolEnv = () => ({
  HOME: process.env.HOME,
  PATH: '/usr/bin:/bin',
  TMPDIR: process.env.TMPDIR,
});

export function portRefused(origin) {
  const url = new URL(origin);
  const socket = createConnection({
    host: url.hostname === '[::1]' ? '::1' : url.hostname,
    port: Number(url.port || 80),
  });
  return new Promise((resolve) => {
    const finish = (refused) => {
      socket.destroy();
      resolve(refused);
    };
    socket.once('error', (error) => finish(error.code === 'ECONNREFUSED'));
    socket.once('connect', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

async function isAppRunning() {
  const { stdout } = await exec('/usr/bin/lsappinfo', ['find', 'bundleid=' + bundleId], {
    timeout: 3000,
    env: toolEnv(),
  });
  return /ASN:0x/i.test(stdout);
}
async function openApp(path) {
  // LaunchServices reuses the existing application instance. Never pass -n.
  await exec('/usr/bin/open', ['-g', '-j', '-a', path], { timeout: 10000, env: toolEnv() });
}

export async function desktopWake(
  config,
  path,
  {
    platform = process.platform,
    probe = portRefused,
    running = isAppRunning,
    launch = openApp,
    clock = Date.now,
    identify = async (path) =>
      (
        await exec(
          '/usr/bin/plutil',
          [
            '-extract',
            'CFBundleIdentifier',
            'raw',
            '-o',
            '-',
            join(path, 'Contents', 'Info.plist'),
          ],
          { timeout: 3000, env: toolEnv() },
        )
      ).stdout.trim(),
    log = (msg) => console.log('[feishu]', msg),
  } = {},
) {
  if (!path) return null;
  if (
    platform !== 'darwin' ||
    config.transport !== 'lark-cli' ||
    !config.ateamOriginFile ||
    !isAbsolute(path)
  ) {
    throw new BridgeFailure('desktop_wake_requires_macos_local_cli');
  }
  const app = realpathSync(path);
  if (!app.endsWith('.app') || (await identify(app)) !== bundleId)
    throw new BridgeFailure('desktop_wake_invalid_app');
  const offline = async () => {
    const published = readLocalOrigin(config.ateamOriginFile, { allowMissing: true });
    if (published === null) return true;
    return published === config.ateamOrigin && (await probe(published));
  };
  return {
    offline,
    async afterInboundFailure(journal, eventKey) {
      // The same exclusive SQLite connection as the inbox keeps the one-request
      // wake receipt across process/port changes. No message content is recorded.
      const db = journal.db;
      db.exec(
        'CREATE TABLE IF NOT EXISTS desktop_wakes (event_key TEXT PRIMARY KEY, attempted_at INTEGER)',
      );
      if (db.prepare('SELECT 1 FROM desktop_wakes WHERE event_key=?').get(eventKey)) return;
      if (!(await offline())) return;
      const now = clock();
      // A burst waits for one launch. The related inbox entries still retry normally.
      if (
        db.prepare('SELECT 1 FROM desktop_wakes WHERE attempted_at>? LIMIT 1').get(now - cooldown)
      ) {
        db.prepare('INSERT OR IGNORE INTO desktop_wakes(event_key) VALUES(?)').run(eventKey);
        return;
      }
      if ((await running()) || !(await offline())) return;
      try {
        await launch(app);
      } finally {
        // Bound failed OS launch attempts as well. Another fresh mention after
        // the cooldown can try again; background status polling never launches.
        db.prepare('INSERT OR IGNORE INTO desktop_wakes(event_key,attempted_at) VALUES(?,?)').run(
          eventKey,
          now,
        );
      }
      log('已为待处理的飞书请求唤起 Ateam');
    },
  };
}

export class DesktopWakeBridge extends FeishuBridge {
  constructor(options, wake) {
    super(options);
    this.wake = wake;
  }
  async process(event) {
    try {
      return await super.process(event);
    } catch (error) {
      // Only inbound processing reaches this hook. FeishuBridge has already
      // verified the raw sender, tenant, mention and bindings before contacting Ateam.
      if (error instanceof BridgeFailure && error.code === 'ateam_connection_failed') {
        try {
          await this.wake.afterInboundFailure(this.journal, event.key);
        } catch {
          this.report('inbox', 'desktop_wake_failed');
        }
      }
      throw error;
    }
  }
}
