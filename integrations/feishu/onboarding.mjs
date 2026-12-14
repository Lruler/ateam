import { registerApp } from '@larksuiteoapi/node-sdk';

const scopes = [
  'application:bot.basic_info:read',
  'application:application:patch',
  'tenant:tenant:readonly',
  'im:chat:create',
  'im:chat:read',
  'im:chat.members:read',
  'im:message.group_at_msg:readonly',
  'im:message:send_as_bot',
];
const personalChatScope = 'im:message.p2p_msg:readonly';
const officialVerificationHosts = new Set(['open.feishu.cn', 'open.larksuite.com']);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function checkCredentials({ appId, appSecret, ownerOpenId, brand }) {
  if (
    !/^cli_[a-f\d]{16}$/i.test(appId) ||
    typeof appSecret !== 'string' ||
    !appSecret ||
    !/^ou_[A-Za-z0-9_-]+$/.test(ownerOpenId) ||
    !['feishu', 'lark'].includes(brand)
  ) {
    throw new Error('飞书未返回完整的专属应用凭证或扫码用户身份');
  }
}

function checkProfile({ name, avatarUrl, avatarPng }) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('请选择有名称的 Ateam Agent');
  if (
    avatarPng &&
    (!(avatarPng instanceof Uint8Array) ||
      !Buffer.from(avatarPng.subarray(0, 8)).equals(pngSignature))
  ) {
    throw new Error('Ateam 头像需要是 PNG 图片');
  }
  if (avatarUrl) {
    const url = new URL(avatarUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash)
      throw new Error('飞书头像预填需要公开的 HTTPS 图片地址');
  }
}

async function callApi(fetchImpl, origin, path, action, options = {}) {
  let response, payload;
  try {
    options.signal?.throwIfAborted();
    response = await fetchImpl(origin + '/open-apis/' + path, {
      ...options,
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    payload = await response.json();
  } catch {
    options.signal?.throwIfAborted();
    throw new Error(action + '失败，请检查飞书网络连接后重试');
  }
  if (!response.ok || (payload?.code !== undefined && payload.code !== 0)) {
    const code = Number.isSafeInteger(payload?.code) ? payload.code : response.status;
    throw new Error(action + '失败（' + code + '）');
  }
  return payload;
}

async function profileApi(credentials, fetchImpl, signal) {
  checkCredentials(credentials);
  signal?.throwIfAborted();
  const origin =
    credentials.brand === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn';
  const grant = await callApi(
    fetchImpl,
    origin,
    'auth/v3/tenant_access_token/internal',
    '验证飞书应用',
    {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: credentials.appId, app_secret: credentials.appSecret }),
    },
  );
  if (typeof grant.tenant_access_token !== 'string' || !grant.tenant_access_token)
    throw new Error('飞书未确认应用身份');
  return (path, action, options = {}) =>
    callApi(fetchImpl, origin, path, action, {
      ...options,
      signal,
      headers: { ...options.headers, authorization: 'Bearer ' + grant.tenant_access_token },
    });
}

// Called once for a dedicated app issued by the createOnly grant, including recovery
// when authorization was saved but bot initialization had not finished.
export async function inspectAgentBot(credentials, profile, { signal, fetchImpl = fetch } = {}) {
  checkProfile(profile);
  const api = await profileApi(credentials, fetchImpl, signal);
  const [botResult, tenantResult] = await Promise.all([
    api('bot/v3/info', '读取飞书机器人'),
    api('tenant/v2/tenant/query', '读取飞书企业'),
  ]);
  const bot = botResult.bot,
    tenantKey = tenantResult?.data?.tenant?.tenant_key;
  if (
    !/^ou_[A-Za-z0-9_-]+$/.test(bot?.open_id) ||
    typeof bot.app_name !== 'string' ||
    !bot.app_name ||
    typeof tenantKey !== 'string' ||
    !tenantKey
  )
    throw new Error('飞书未确认机器人或企业身份');
  const name = profile.name.trim(),
    errors = [];
  let draftChanged = false;
  const patch = async (body, action) => {
    await api('application/v7/applications/' + credentials.appId + '/base', action, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    draftChanged = true;
  };
  if (bot.app_name !== name) {
    try {
      await patch(
        {
          i18ns: [
            { i18n_key: 'zh_cn', name },
            { i18n_key: 'en_us', name },
          ],
        },
        '更新飞书应用名称',
      );
    } catch (error) {
      signal?.throwIfAborted();
      errors.push(error.message);
    }
  }
  if (profile.avatarPng || profile.avatarUrl) {
    try {
      let url = profile.avatarUrl;
      if (profile.avatarPng) {
        const form = new FormData();
        form.append('avatar', new Blob([profile.avatarPng], { type: 'image/png' }), 'avatar.png');
        const uploaded = await api('application/v7/app_avatar/upload', '上传飞书应用头像', {
          method: 'POST',
          body: form,
        });
        url = uploaded.data?.url;
        if (typeof url !== 'string' || !url.startsWith('https://'))
          throw new Error('飞书未返回头像地址');
      }
      if (url !== bot.avatar_url) await patch({ avatar_url: url }, '更新飞书应用头像');
    } catch (error) {
      signal?.throwIfAborted();
      errors.push(error.message);
    }
  }
  signal?.throwIfAborted();
  return {
    appId: credentials.appId,
    brand: credentials.brand,
    ownerOpenId: credentials.ownerOpenId,
    botOpenId: bot.open_id,
    botName: bot.app_name,
    tenantKey,
    avatarUrl: typeof bot.avatar_url === 'string' ? bot.avatar_url : undefined,
    brandingStatus: errors.length ? 'needs_attention' : draftChanged ? 'needs_publish' : 'accepted',
    ...(errors.length && { brandingMessage: errors.join(' ') }),
  };
}

function registrationError(error) {
  switch (error?.code) {
    case 'abort':
      return new Error('扫码接入已取消');
    case 'access_denied':
      return new Error('飞书授权已拒绝');
    case 'expired_token':
      return new Error('二维码已过期，请重新扫码');
    default:
      return new Error('飞书注册请求失败，请重新获取二维码');
  }
}

async function authorizeBot({ signal, onQRCode }, appOptions, register) {
  if (typeof onQRCode !== 'function') throw new Error('缺少飞书接入回调');
  signal?.throwIfAborted();
  let grant;
  const startup = new AbortController();
  const registrationSignal = signal ? AbortSignal.any([startup.signal, signal]) : startup.signal;
  const timer = setTimeout(() => startup.abort(), 15_000);
  // The SDK observes AbortSignal during polling, but not while waiting for the initial QR HTTP response.
  let onAbort;
  const canceled = new Promise((_, reject) => {
    onAbort = () => reject({ code: startup.signal.aborted ? 'start_timeout' : 'abort' });
    registrationSignal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    grant = await Promise.race([
      canceled,
      register({
        source: 'ateam',
        ...appOptions,
        signal: registrationSignal,
        onQRCodeReady({ url, expireIn }) {
          clearTimeout(timer);
          if (registrationSignal.aborted) return;
          const location = new URL(url);
          if (
            location.protocol !== 'https:' ||
            !officialVerificationHosts.has(location.host) ||
            location.username ||
            location.password ||
            !Number.isFinite(expireIn) ||
            expireIn <= 0
          ) {
            throw new Error('飞书验证地址或有效期无效');
          }
          onQRCode({ url, expiresAt: Date.now() + expireIn * 1000 });
        },
      }),
    ]);
  } catch (error) {
    // SDK HTTP errors can include the poll request body. Never surface them through IPC/logging.
    throw registrationError(error);
  } finally {
    clearTimeout(timer);
    registrationSignal.removeEventListener('abort', onAbort);
  }
  const credentials = {
    appId: grant.client_id,
    appSecret: grant.client_secret,
    ownerOpenId: grant.user_info?.open_id,
    brand: grant.user_info?.tenant_brand ?? 'feishu',
  };
  checkCredentials(credentials);
  return credentials;
}

export async function authorizeAgentBotPrivateChat(
  existing,
  options,
  { register = registerApp } = {},
) {
  const credentials = await authorizeBot(
    options,
    {
      appId: existing.appId,
      addons: { preset: false, scopes: { tenant: [personalChatScope] } },
    },
    register,
  );
  options.signal?.throwIfAborted();
  if (
    credentials.appId !== existing.appId ||
    credentials.ownerOpenId !== existing.ownerOpenId ||
    credentials.brand !== existing.brand
  ) {
    throw new Error('请使用原来接入此 Agent 的飞书账号授权');
  }
  return credentials;
}

export async function registerAgentBot(
  options,
  { register = registerApp, fetchImpl = fetch } = {},
) {
  const { name, avatarUrl, avatarPng, signal, onCredentials, onAuthorized, personalChat } = options;
  checkProfile(options);
  if (typeof onAuthorized !== 'function') throw new Error('缺少飞书接入回调');
  const credentials = await authorizeBot(
    options,
    {
      createOnly: true,
      appPreset: { name: name.trim(), ...(avatarUrl && { avatar: avatarUrl }) },
      addons: {
        preset: false,
        scopes: { tenant: personalChat ? [...scopes, personalChatScope] : scopes },
        events: { items: { tenant: ['im.message.receive_v1'] } },
      },
    },
    register,
  );
  // Retain a completed grant before any additional network calls. The main process owns its encrypted storage.
  if (onCredentials) await onCredentials(credentials);
  signal?.throwIfAborted();
  const result = await inspectAgentBot(
    credentials,
    { name, avatarUrl, avatarPng },
    { fetchImpl, signal },
  );
  signal?.throwIfAborted();
  await onAuthorized({ ...credentials, ...result });
  return result;
}
