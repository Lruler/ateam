import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { BridgeFailure } from './ateam-client.mjs';

const exec = promisify(execFile);
const eventKey = 'im.message.receive_v1';
const messageId = /^om_[0-9a-z_-]{1,125}$/i;

function childEnv() {
  // The CLI manages its own credentials. Ateam bearer tokens are only for the bridge.
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('ATEAM_FEISHU_')),
  );
}

async function runJson(binary, args) {
  let stdout;
  try {
    ({ stdout } = await exec(binary, args, {
      env: childEnv(),
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    }));
  } catch (error) {
    let detail;
    try {
      detail = JSON.parse(error.stderr || error.stdout).error;
    } catch {}
    const code = Number.isInteger(detail?.code) ? detail.code : 'unavailable';
    // A deleted/invisible message cannot be hydrated. Auth, scope, throttling
    // and network errors can recover after operators restore the same profile.
    throw new BridgeFailure('lark_cli_' + code, ![230011, 230110].includes(code));
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new BridgeFailure('lark_cli_invalid_json', true);
  }
}

async function botResult(call, args) {
  const result = await call([...args, '--as', 'bot']);
  if (result?.ok !== true || result.identity !== 'bot')
    throw new BridgeFailure('lark_cli_bot_required', true);
  return result.data;
}

export async function cliTransport(config, run = runJson) {
  const args = (profile, argv) => (profile ? ['--profile', profile, ...argv] : argv);
  const selected = await run(config.cliBinary, args(config.cliProfile, ['config', 'show']));
  if (
    selected.appId !== config.appId ||
    !selected.profile ||
    (config.cliProfile && selected.profile !== config.cliProfile)
  ) {
    throw new BridgeFailure('lark_cli_profile_mismatch');
  }
  const command = (argv) => args(selected.profile, argv);
  const call = (argv) => run(config.cliBinary, command(argv));

  async function roster(chatId) {
    const data = await botResult(call, [
      'im',
      '+chat-members-list',
      '--chat-id',
      chatId,
      '--page-all',
      '--page-limit',
      '0',
    ]);
    const bot = data?.bots?.some(
      (m) =>
        m.app_id === config.appId &&
        m.member_id === config.botOpenId &&
        m.tenant_key === config.tenantKey,
    );
    const incomplete =
      data?.has_more === true ||
      Boolean(data?.truncations?.length) ||
      !Array.isArray(data?.users) ||
      !Array.isArray(data?.bots) ||
      (data.user_total != null && String(data.user_total) !== String(data.users.length)) ||
      (data.bot_total != null && String(data.bot_total) !== String(data.bots.length));
    if (data?.chat_id !== chatId || !bot) {
      throw new BridgeFailure(
        incomplete ? 'lark_cli_roster_incomplete' : 'lark_cli_group_bot_mismatch',
        true,
      );
    }
    return {
      incomplete,
      hasOtherMembers:
        (data.agent_total != null && String(data.agent_total) !== '0') ||
        (data.agents != null && (!Array.isArray(data.agents) || data.agents.length > 0)) ||
        (data.bots ?? []).some(
          (m) => m.app_id !== config.appId || m.member_id !== config.botOpenId,
        ) ||
        (data.users ?? []).some(
          (m) => m.tenant_key !== config.tenantKey || !config.actors.has(m.member_id),
        ),
      users: new Set(
        (data.users ?? []).filter((m) => m.tenant_key === config.tenantKey).map((m) => m.member_id),
      ),
    };
  }

  async function check({ verifyBindings = true } = {}) {
    const status = await call(['auth', 'status', '--json', '--verify']);
    if (status.appId !== config.appId || status.identities?.bot?.verified !== true)
      throw new BridgeFailure('lark_cli_unverified_bot');
    if (verifyBindings) {
      const users = new Set();
      let incomplete = false;
      for (const chatId of config.groups.keys()) {
        const page = await roster(chatId);
        incomplete ||= page.incomplete;
        for (const openId of page.users) users.add(openId);
      }
      if ([...config.actors.keys()].some((id) => !users.has(id))) {
        throw new BridgeFailure(
          incomplete ? 'lark_cli_roster_incomplete' : 'lark_cli_member_not_found',
          incomplete,
        );
      }
    }
    const decision = await botResult(call, ['event', 'consume', eventKey, '--dry-run']);
    if (decision?.decision?.status !== 'ready')
      throw new BridgeFailure('lark_cli_subscription_unavailable');
  }

  return {
    check,
    command,
    async lookup(event) {
      const page = await roster(event.chatId);
      if (!page.users.has(event.openId)) {
        throw new BridgeFailure(
          page.incomplete ? 'lark_cli_roster_incomplete' : 'lark_cli_member_not_found',
          page.incomplete,
        );
      }
      const data = await botResult(call, [
        'api',
        'GET',
        '/open-apis/im/v1/messages/' + event.lookupId,
        '--params',
        '{"user_id_type":"open_id"}',
      ]);
      const msg = data?.items?.find((m) => m?.message_id === event.lookupId);
      if (
        !msg ||
        msg.chat_id !== event.chatId ||
        msg.deleted ||
        msg.msg_type !== 'text' ||
        msg.sender?.sender_type !== 'user' ||
        msg.sender.id_type !== 'open_id' ||
        msg.sender.id !== event.openId ||
        msg.sender.tenant_key !== config.tenantKey
      ) {
        throw new BridgeFailure('lark_cli_message_mismatch');
      }
      return {
        app_id: config.appId,
        tenant_key: config.tenantKey,
        sender: {
          sender_type: 'user',
          tenant_key: msg.sender.tenant_key,
          sender_id: { open_id: msg.sender.id },
        },
        message: {
          message_id: msg.message_id,
          root_id: msg.root_id,
          parent_id: msg.parent_id,
          thread_id: msg.thread_id,
          chat_id: msg.chat_id,
          chat_type: 'group',
          message_type: msg.msg_type,
          content: msg.body?.content,
          mentions: (msg.mentions ?? []).map((m) => ({
            key: m.key,
            name: m.name,
            id: {
              open_id:
                m.id_type === 'open_id'
                  ? m.id
                  : m.id_type === 'app_id' &&
                      m.id === config.appId &&
                      m.tenant_key === config.tenantKey
                    ? config.botOpenId
                    : undefined,
            },
          })),
        },
      };
    },
    async reply(
      { chatId, rootId, mainChatReplyTo, text, uuid, openId },
      authorizeViewer,
      beforeSend,
    ) {
      const members = await roster(chatId);
      if (openId) {
        if (members.incomplete) throw new BridgeFailure('lark_cli_roster_incomplete', true);
        if (
          !members.users.has(openId) ||
          members.hasOtherMembers ||
          !authorizeViewer ||
          !beforeSend
        )
          throw new BridgeFailure('feishu_answer_audience_changed');
        for (const memberId of members.users) {
          if (memberId !== openId) await authorizeViewer(memberId);
        }
        // The group may change during the Ateam permission lookups. Check its current audience at send time.
        const [latest, chat] = await Promise.all([
          roster(chatId),
          botResult(call, ['api', 'GET', '/open-apis/im/v1/chats/' + chatId]),
        ]);
        if (
          chat?.chat_type !== 'private' ||
          chat.external !== false ||
          chat.tenant_key !== config.tenantKey
        )
          throw new BridgeFailure('feishu_answer_group_not_private');
        if (latest.incomplete) throw new BridgeFailure('lark_cli_roster_incomplete', true);
        if (
          latest.hasOtherMembers ||
          (chat.agent_count != null && String(chat.agent_count) !== '0') ||
          (chat.bot_count != null && String(chat.bot_count) !== '1') ||
          (chat.user_count != null && String(chat.user_count) !== String(latest.users.size)) ||
          latest.users.size !== members.users.size ||
          [...latest.users].some((id) => !members.users.has(id))
        )
          throw new BridgeFailure('feishu_answer_audience_changed');
        beforeSend();
      }
      const data = await botResult(call, [
        'im',
        '+messages-reply',
        ...(mainChatReplyTo ? [] : ['--reply-in-thread']),
        '--message-id',
        mainChatReplyTo ?? rootId,
        '--text',
        text,
        '--idempotency-key',
        uuid,
      ]);
      if (!messageId.test(data?.message_id ?? ''))
        throw new BridgeFailure('lark_cli_missing_reply', true);
    },
  };
}

export function acceptCliEvent(config, bridge, event) {
  if (
    event?.type !== eventKey ||
    event.chat_type !== 'group' ||
    event.message_type !== 'text' ||
    event.sender_type !== 'user' ||
    !config.groups.has(event.chat_id) ||
    !config.actors.has(event.sender_id) ||
    !Array.isArray(event.mentions) ||
    !event.mentions.some((m) => m?.id === config.botOpenId)
  )
    return false;
  return bridge.receiveReference({
    chatId: event.chat_id,
    openId: event.sender_id,
    messageId: event.message_id,
    rootId: event.root_id || (event.reply_to ? null : event.message_id),
  });
}

// Keep stdin open for the lifetime of event consume. Closing it asks the official
// CLI (including the npm launcher) to release this consumer without stopping a shared bus.
export async function consumeCli(config, transport, onEvent, signal, log, start = spawn) {
  const args = transport.command([
    'event',
    'consume',
    eventKey,
    '--as',
    'bot',
    '--jq',
    'select(.chat_type=="group" and .message_type=="text" and .sender_type=="user") | {type,chat_type,message_type,sender_type,chat_id,sender_id,message_id,root_id,reply_to,mentions}',
  ]);
  let waitMs = 1000;
  while (!signal.aborted) {
    const child = start(config.cliBinary, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv(),
    });
    const closed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const stop = () => child.stdin.end();
    signal.addEventListener('abort', stop, { once: true });
    const readyTimeout = setTimeout(stop, 45_000);
    const stderr = createInterface({ input: child.stderr });
    stderr.on('line', (line) => {
      if (/^\[event\] ready event_key=im\.message\.receive_v1(?:\s|$)/.test(line.trim())) {
        clearTimeout(readyTimeout);
        log('飞书 CLI 消息订阅已就绪');
      } else if (/drop|overflow/i.test(line)) log('飞书 CLI 报告投递丢失，请核对事件日志');
    });
    const started = Date.now();
    const lines = createInterface({ input: child.stdout });
    // Persist each valid reference synchronously while draining the event pipe.
    // Failing to persist must stop the process so its supervisor can surface the failure.
    let writeFailure;
    lines.on('line', (line) => {
      if (writeFailure || !line) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        log('飞书 CLI 收到无法解析的事件');
        return;
      }
      try {
        onEvent(event);
      } catch (error) {
        writeFailure = error;
        stop();
      }
    });
    try {
      await closed;
    } catch {
      log('飞书 CLI 进程启动失败');
    } finally {
      clearTimeout(readyTimeout);
      signal.removeEventListener('abort', stop);
      stderr.close();
      lines.close();
    }
    if (writeFailure) throw new BridgeFailure('lark_cli_journal_write_failed');
    if (signal.aborted) break;
    if (Date.now() - started >= 60_000) waitMs = 1000;
    log('飞书 CLI 订阅已中断，将重新连接');
    await delay(waitMs, undefined, { signal }).catch(() => {});
    waitMs = Math.min(waitMs * 2, 30_000);
  }
}
