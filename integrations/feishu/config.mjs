import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const safeId = /^[0-9a-z_-]{1,128}$/i;
const envName = /^ATEAM_FEISHU_[A-Z0-9_]+$/;

function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少 ' + label);
  return value.trim();
}

function id(value, label, prefix = '') {
  const result = required(value, label);
  if (!safeId.test(result) || !result.startsWith(prefix)) throw new Error(label + ' 格式无效');
  return result;
}

function origin(value, label, allowLoopback) {
  let url;
  try {
    url = new URL(required(value, label));
  } catch {
    throw new Error(label + ' 必须是服务 Origin');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (allowLoopback && loopback && url.protocol === 'http:'))
  ) {
    throw new Error(label + ' 必须是 HTTPS Origin；本地 Ateam 可使用回环 HTTP');
  }
  return url.origin;
}

function indexBy(items, listName, mapItem) {
  if (!Array.isArray(items) || !items.length) throw new Error(listName + ' 至少配置一项');
  const result = new Map();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') throw new Error(listName + ' 中有无效记录');
    const [key, value] = mapItem(raw);
    if (result.has(key)) throw new Error(listName + ' 中有重复记录');
    result.set(key, value);
  }
  return result;
}

function readPrivateFile(path, label) {
  if (!isAbsolute(required(path, label))) throw new Error(label + ' 需要绝对路径');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      stat.size > 16384
    ) {
      throw new Error(label + ' 需要当前用户独占的普通文件');
    }
    return required(readFileSync(fd, 'utf8'), label);
  } finally {
    closeSync(fd);
  }
}

export function readLocalOrigin(path, { allowMissing = false } = {}) {
  let value;
  try {
    value = readPrivateFile(path, 'ateamOriginFile');
  } catch (error) {
    // Normal desktop shutdown unpublishes its endpoint. Only this condition
    // means offline: permission failures, symlinks and malformed origins fail closed.
    if (allowMissing && error?.code === 'ENOENT') return null;
    throw error;
  }
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}\/?$/.test(value)) {
    throw new Error('ateamOriginFile 需要显式指定端口的回环 HTTP Origin');
  }
  return origin(value, 'ateamOriginFile', true);
}

function desktopLocation(value) {
  if (value === undefined) return;
  const label = required(value, 'groups.desktopLocation');
  if (label.length > 100 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}「」]/u.test(value)) {
    throw new Error('groups.desktopLocation 需要单行可见标签，最多 100 个字符');
  }
  return label;
}

function relayAgentAnswers(value) {
  if (value !== undefined && typeof value !== 'boolean')
    throw new Error('groups.relayAgentAnswers 需要布尔值');
  return value === true;
}

function actorToken(raw, env) {
  if (raw.tokenFile !== undefined) {
    if (raw.tokenEnv !== undefined) throw new Error('用户凭据需要选择 tokenEnv 或 tokenFile');
    return readPrivateFile(raw.tokenFile, 'users.tokenFile');
  }
  const tokenEnv = required(raw.tokenEnv, 'users.tokenEnv');
  if (!envName.test(tokenEnv)) throw new Error('users.tokenEnv 必须使用 ATEAM_FEISHU_ 前缀');
  return required(env[tokenEnv], tokenEnv);
}

export function readConfig(env = process.env, { allowMissingOrigin = false } = {}) {
  const path = required(env.ATEAM_FEISHU_CONFIG, 'ATEAM_FEISHU_CONFIG');
  let input;
  try {
    input = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('无法读取飞书桥接配置 JSON');
  }
  if (!input || typeof input !== 'object') throw new Error('桥接配置必须是 JSON 对象');
  const stateFile = required(input.stateFile, 'stateFile');
  if (!isAbsolute(stateFile)) throw new Error('stateFile 需要绝对路径');
  const groups = indexBy(input.groups, 'groups', (raw) => [
    id(raw.chatId, 'groups.chatId', 'oc_'),
    {
      workspaceId: id(raw.workspaceId, 'groups.workspaceId'),
      channelId: id(raw.channelId, 'groups.channelId'),
      coordinatorId: id(raw.coordinatorId, 'groups.coordinatorId'),
      desktopLocation: desktopLocation(raw.desktopLocation),
      relayAgentAnswers: relayAgentAnswers(raw.relayAgentAnswers),
    },
  ]);
  const actors = indexBy(input.users, 'users', (raw) => {
    return [
      id(raw.openId, 'users.openId', 'ou_'),
      { userId: id(raw.userId, 'users.userId'), token: actorToken(raw, env) },
    ];
  });
  if (new Set([...actors.values()].map((actor) => actor.userId)).size !== actors.size) {
    throw new Error('每个 Ateam 帐号只能绑定一个飞书身份');
  }
  const transport = input.transport ?? 'sdk';
  if (!['sdk', 'lark-cli'].includes(transport)) throw new Error('transport 需要 sdk 或 lark-cli');
  if (transport !== 'lark-cli' && [...groups.values()].some((group) => group.relayAgentAnswers))
    throw new Error('飞书答复需要 lark-cli 传输核对当前群成员');
  const appId = required(input.appId ?? env.ATEAM_FEISHU_APP_ID, 'appId');
  if (!/^cli_[a-f0-9]{16}$/i.test(appId)) throw new Error('ATEAM_FEISHU_APP_ID 格式无效');
  if (input.ateamOriginFile !== undefined && input.ateamOrigin !== undefined) {
    throw new Error('Ateam 服务地址需要选择 ateamOrigin 或 ateamOriginFile');
  }
  return {
    appId,
    transport,
    cliProfile: input.cliProfile === undefined ? null : required(input.cliProfile, 'cliProfile'),
    cliBinary: env.ATEAM_FEISHU_CLI || 'lark-cli',
    appSecret:
      transport === 'sdk'
        ? required(env.ATEAM_FEISHU_APP_SECRET, 'ATEAM_FEISHU_APP_SECRET')
        : undefined,
    tenantKey: id(input.tenantKey, 'tenantKey'),
    botOpenId: id(input.botOpenId, 'botOpenId', 'ou_'),
    ateamOriginFile: input.ateamOriginFile,
    ateamOrigin:
      input.ateamOriginFile !== undefined
        ? readLocalOrigin(input.ateamOriginFile, {
            allowMissing: allowMissingOrigin && transport === 'lark-cli',
          })
        : origin(input.ateamOrigin, 'ateamOrigin', true),
    taskLinkOrigin: input.taskLinkOrigin
      ? origin(input.taskLinkOrigin, 'taskLinkOrigin', false)
      : null,
    stateFile,
    actors,
    groups,
  };
}
