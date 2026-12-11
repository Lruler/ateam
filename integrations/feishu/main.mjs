import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  Client,
  defaultHttpInstance,
  EventDispatcher,
  LoggerLevel,
  WSClient,
} from '@larksuiteoapi/node-sdk';
import { ateamClient, BridgeFailure } from './ateam-client.mjs';
import { FeishuBridge } from './bridge.mjs';
import { readConfig, readLocalOrigin } from './config.mjs';
import { acceptCliEvent, cliTransport, consumeCli } from './cli-transport.mjs';
import { Journal } from './journal.mjs';
import { desktopWake, DesktopWakeBridge } from './desktop-wake.mjs';

function watchOrigin(config, restart, allowMissing = false) {
  if (!config.ateamOriginFile) return;
  let wasUnpublished = config.ateamOrigin === null;
  return setInterval(() => {
    try {
      const published = readLocalOrigin(config.ateamOriginFile, { allowMissing });
      if (published === null) {
        wasUnpublished = true;
        return;
      }
      if (!wasUnpublished && published === config.ateamOrigin) return;
    } catch {}
    console.error('[feishu] 本地 Ateam 服务地址已变更，等待服务管理器重新启动');
    process.exitCode = 1;
    restart();
  }, 1000);
}

async function runCli(config, ateam, journal, feishu, wake) {
  const options = {
    config,
    ateam,
    journal,
    feishu,
    report: (stage, code) => console.error('[feishu]', stage, code),
  };
  const bridge = wake ? new DesktopWakeBridge(options, wake) : new FeishuBridge(options);
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  const work = () => {
    if (!lifetime.signal.aborted)
      void bridge.runOnce().catch(() => console.error('[feishu] 无法处理本地消息队列'));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const timer = setInterval(work, 2000);
  const originTimer = watchOrigin(config, stop, Boolean(wake));
  try {
    work();
    await consumeCli(
      config,
      feishu,
      (event) => {
        if (acceptCliEvent(config, bridge, event)) setImmediate(work);
      },
      lifetime.signal,
      (message) => console.log('[feishu]', message),
    );
  } finally {
    stop();
    clearInterval(timer);
    clearInterval(originTimer);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    try {
      await bridge.running;
    } finally {
      journal.close();
    }
  }
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const config = readConfig(process.env, {
    allowMissingOrigin:
      !checkOnly && process.platform === 'darwin' && Boolean(process.env.ATEAM_FEISHU_WAKE_APP),
  });
  const request = config.ateamOriginFile
    ? (...args) => {
        // The loopback publisher is owned by the desktop service. Do not send a
        // bearer token to a stale local endpoint while waiting for the restart.
        if (!config.ateamOrigin || readLocalOrigin(config.ateamOriginFile) !== config.ateamOrigin)
          throw new BridgeFailure('ateam_origin_changed', true);
        return fetch(...args);
      }
    : fetch;
  const ateam = ateamClient(config.ateamOrigin, request);
  const wake = await desktopWake(config, process.env.ATEAM_FEISHU_WAKE_APP);
  let offline = false;
  let checked = 0;
  for (const actor of config.actors.values()) {
    try {
      await ateam.assertCompatible(actor);
      checked++;
      if (!checkOnly) break;
    } catch (error) {
      if (
        !checkOnly &&
        wake &&
        error?.code === 'ateam_connection_failed' &&
        (await wake.offline())
      ) {
        offline = true;
        break;
      }
      if (checkOnly || error?.code !== 'ateam_session_required') throw error;
    }
  }
  if (!checked && !offline) throw new BridgeFailure('ateam_session_required');
  if (offline) {
    console.log('[feishu] 本地 Ateam 已离线，继续监听飞书消息');
    // Finish the skipped handshake with the actual actor before its first write.
    const authorize = ateam.authorize;
    ateam.authorize = async (actor, binding) => {
      if (offline) {
        await ateam.assertCompatible(actor);
        offline = false;
      }
      return authorize(actor, binding);
    };
  }
  const cli = config.transport === 'lark-cli' ? await cliTransport(config) : null;
  if (cli) await cli.check({ verifyBindings: checkOnly });
  if (checkOnly) {
    if (cli) console.log('已验证飞书 CLI 机器人、群成员绑定和订阅预检。');
    console.log('已验证 ' + checked + ' 个 Ateam 会话和消息建任务接口。');
    return;
  }

  process.umask(0o077);
  mkdirSync(dirname(config.stateFile), { recursive: true, mode: 0o700 });
  const journal = new Journal(config.stateFile);
  if (cli) return runCli(config, ateam, journal, cli, wake);
  const logger = {
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {
      console.error('[feishu] SDK 请求或连接出现错误');
    },
  };
  const base = {
    appId: config.appId,
    appSecret: config.appSecret,
    logger,
    loggerLevel: LoggerLevel.error,
  };
  defaultHttpInstance.defaults.timeout = 10_000;
  const client = new Client(base);
  const feishu = {
    async reply({ rootId, text, uuid }) {
      let result;
      try {
        result = await client.im.v1.message.reply({
          path: { message_id: rootId },
          data: {
            msg_type: 'text',
            content: JSON.stringify({ text }),
            reply_in_thread: true,
            uuid,
          },
        });
      } catch (error) {
        const status = error?.response?.status;
        const code = error?.response?.data?.code;
        if (status === 429 || code === 230020 || code === 99991400) {
          throw new BridgeFailure('feishu_rate_limited', true);
        }
        if (typeof status === 'number' && status >= 400 && status < 500) {
          throw new BridgeFailure('feishu_http_' + status);
        }
        throw new BridgeFailure('feishu_connection_failed', true);
      }
      if (result?.code !== 0) {
        const code = Number.isInteger(result?.code) ? result.code : 'invalid_response';
        throw new BridgeFailure(
          'feishu_reply_' + code,
          code === 230020 || code === 99991400 || code === 'invalid_response',
        );
      }
    },
  };

  const bridge = new FeishuBridge({
    config,
    journal,
    ateam,
    feishu,
    report: (stage, code) => console.error('[feishu]', stage, code),
  });
  let timer;
  let stopping;
  let originTimer;
  const work = () => {
    if (!stopping)
      void bridge.runOnce().catch(() => console.error('[feishu] 无法处理本地消息队列'));
  };
  const socket = new WSClient({
    ...base,
    onReady: () => console.log('[feishu] 飞书长连接已建立'),
    onReconnecting: () => console.log('[feishu] 飞书长连接正在重连'),
    onReconnected: () => console.log('[feishu] 飞书长连接已恢复'),
    onError: () => {
      console.error('[feishu] 飞书长连接终止，请检查应用凭证、事件订阅和网络');
      process.exitCode = 1;
      void shutdown();
    },
  });
  function shutdown() {
    stopping ??= (async () => {
      clearInterval(timer);
      clearInterval(originTimer);
      socket.close({ force: true });
      try {
        await bridge.running;
      } finally {
        journal.close();
      }
    })().catch(() => {
      console.error('[feishu] 无法正常关闭桥接进程');
      process.exitCode = 1;
    });
    return stopping;
  }
  const dispatcher = new EventDispatcher({ logger, loggerLevel: LoggerLevel.error }).register({
    'im.message.receive_v1': async (event) => {
      if (!stopping && bridge.receive(event)) setImmediate(work);
    },
  });
  originTimer = watchOrigin(config, shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  try {
    await socket.start({ eventDispatcher: dispatcher });
  } catch {
    await shutdown();
    throw new BridgeFailure('feishu_start_failed');
  }
  if (!stopping) {
    timer = setInterval(work, 2000);
    work();
  }
}

main().catch((error) => {
  console.error(
    error instanceof BridgeFailure ? error.code : '飞书桥接启动失败，请检查配置和状态文件。',
  );
  process.exitCode = 1;
});
