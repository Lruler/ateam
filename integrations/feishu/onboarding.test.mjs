import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeAgentBotPrivateChat, registerAgentBot, inspectAgentBot } from './onboarding.mjs';

const appId = 'cli_0123456789abcdef';
const credentials = {
  appId,
  appSecret: 'local-fixture-secret',
  ownerOpenId: 'ou_owner',
  brand: 'feishu',
};
const profile = { name: '产品搭档' };
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const registered = {
  client_id: appId,
  client_secret: credentials.appSecret,
  user_info: { open_id: credentials.ownerOpenId, tenant_brand: 'feishu' },
};
const qr = 'https://open.feishu.cn/page/launcher?user_code=fixture';
function mockFetch(calls, refusal, bot = { app_name: profile.name }, code = 99991672) {
  return async (url, options) => {
    const { pathname, origin } = new URL(url);
    assert.equal(origin, 'https://open.feishu.cn');
    assert.equal(options.redirect, 'error');
    let data;
    if (pathname.endsWith('/tenant_access_token/internal')) {
      assert.deepEqual(JSON.parse(options.body), {
        app_id: appId,
        app_secret: credentials.appSecret,
      });
      data = { tenant_access_token: 'tenant_fixture' };
    } else {
      assert.equal(options.headers.authorization, 'Bearer tenant_fixture');
      if (pathname.endsWith('/bot/v3/info')) data = { bot: { open_id: 'ou_bot', ...bot } };
      if (pathname.endsWith('/tenant/query'))
        data = { data: { tenant: { tenant_key: 'tenant_fixture' } } };
      if (pathname.endsWith('/app_avatar/upload')) {
        assert.equal(options.body.get('avatar').type, 'image/png');
        data = { data: { url: 'https://feishucdn.test/avatar.png' } };
      }
      if (pathname.endsWith('/base')) {
        const body = JSON.parse(options.body);
        if (body.i18ns)
          assert.deepEqual(body.i18ns, [
            { i18n_key: 'zh_cn', name: profile.name },
            { i18n_key: 'en_us', name: profile.name },
          ]);
        else assert.equal(typeof body.avatar_url, 'string');
      }
    }
    calls.push(pathname);
    return Response.json({ code: pathname.endsWith(refusal || '/never') ? code : 0, ...data });
  };
}

test('scanner authorizes a new named bot, stores credentials before OpenAPI and returns no secret', async () => {
  const calls = [];
  const result = await registerAgentBot(
    {
      ...profile,
      avatarUrl: 'https://assets.example.org/a.png',
      onQRCode(actual) {
        assert.equal(actual.url, qr);
        assert.ok(actual.expiresAt > Date.now());
      },
      onCredentials(value) {
        assert.deepEqual(value, credentials);
        calls.push('saved');
      },
      onAuthorized(value) {
        assert.equal(value.appSecret, credentials.appSecret);
        assert.equal(value.botOpenId, 'ou_bot');
        assert.equal(value.tenantKey, 'tenant_fixture');
        calls.push('verified');
      },
    },
    {
      register: async (input) => {
        assert.equal(input.createOnly, true);
        assert.deepEqual(input.appPreset, {
          name: profile.name,
          avatar: 'https://assets.example.org/a.png',
        });
        assert.equal(input.addons.preset, false);
        assert.equal(input.addons.scopes.tenant.includes('application:application:patch'), true);
        assert.deepEqual(input.addons.events.items.tenant, ['im.message.receive_v1']);
        input.onQRCodeReady({ url: qr, expireIn: 300 });
        return registered;
      },
      fetchImpl: mockFetch(calls, undefined, {
        app_name: profile.name,
        avatar_url: 'https://assets.example.org/a.png',
      }),
    },
  );
  assert.equal(calls[0], 'saved');
  assert.equal(calls.at(-1), 'verified');
  assert.equal(result.brandingStatus, 'accepted');
  assert.equal(result.botName, profile.name);
  assert.equal('appSecret' in result, false);
});

test('new personal bots request single-chat permission and project bots do not', async () => {
  for (const personalChat of [true, false]) {
    await registerAgentBot(
      { ...profile, personalChat, onQRCode() {}, onAuthorized() {} },
      {
        register: async ({ addons }) => {
          assert.equal(addons.scopes.tenant.includes('im:message.p2p_msg:readonly'), personalChat);
          assert.deepEqual(addons.events.items.tenant, ['im.message.receive_v1']);
          return registered;
        },
        fetchImpl: mockFetch([]),
      },
    );
  }
});

test('upgrading a bot only asks the original owner for the single-chat grant on that same app', async () => {
  const options = { onQRCode: (info) => assert.equal(info.url, qr) };
  const register = (grant) => async (input) => {
    assert.equal(input.appId, credentials.appId);
    assert.equal(input.createOnly, undefined);
    assert.deepEqual(input.addons, {
      preset: false,
      scopes: { tenant: ['im:message.p2p_msg:readonly'] },
    });
    input.onQRCodeReady({ url: qr, expireIn: 300 });
    return grant;
  };
  assert.deepEqual(
    await authorizeAgentBotPrivateChat(credentials, options, { register: register(registered) }),
    credentials,
  );
  for (const grant of [
    { ...registered, client_id: 'cli_1123456789abcdef' },
    { ...registered, user_info: { ...registered.user_info, open_id: 'ou_other_account' } },
  ]) {
    await assert.rejects(
      authorizeAgentBotPrivateChat(credentials, options, { register: register(grant) }),
      /原来接入此 Agent 的飞书账号/,
    );
  }
});

test('local PNG is uploaded only to its dedicated application and a draft is not reported live', async () => {
  const calls = [];
  const result = await inspectAgentBot(
    credentials,
    { ...profile, avatarPng: png },
    { fetchImpl: mockFetch(calls) },
  );
  assert.equal(result.brandingStatus, 'needs_publish');
  assert.deepEqual(calls.slice(-2), [
    '/open-apis/application/v7/app_avatar/upload',
    '/open-apis/application/v7/applications/' + appId + '/base',
  ]);
  const denied = await inspectAgentBot(
    credentials,
    { ...profile, avatarPng: png },
    { fetchImpl: mockFetch([], '/app_avatar/upload') },
  );
  assert.equal(denied.brandingStatus, 'needs_attention');
});

test('the two independent draft updates preserve bot connectivity on a partial failure', async () => {
  const calls = [];
  const info = await inspectAgentBot(
    credentials,
    { ...profile, avatarPng: png },
    {
      fetchImpl: mockFetch(calls, '/app_avatar/upload', { app_name: 'Ruler' }),
    },
  );
  assert.equal(info.botName, 'Ruler');
  assert.equal(info.brandingStatus, 'needs_attention');
  assert.match(info.brandingMessage, /上传飞书应用头像.*99991672/);
  assert(calls.some((p) => p.endsWith('/base')));
  assert(!calls.some((p) => p.endsWith('/publish')));
  const attempted = [];
  await inspectAgentBot(
    credentials,
    { ...profile, avatarPng: png },
    {
      fetchImpl: mockFetch(attempted, '/base', { app_name: 'Ruler' }),
    },
  );
  assert(attempted.some((p) => p.endsWith('/app_avatar/upload')));
  assert.equal(attempted.filter((p) => p.endsWith('/base')).length, 2);
});

test('canceling during initial name setup stops the avatar upload', async () => {
  const controller = new AbortController();
  const calls = [];
  const fake = mockFetch(calls, undefined, { app_name: 'Ruler' });
  await assert.rejects(
    inspectAgentBot(
      credentials,
      { ...profile, avatarPng: png },
      {
        signal: controller.signal,
        fetchImpl: async (url, options) => {
          if (url.endsWith('/base')) controller.abort();
          return fake(url, options);
        },
      },
    ),
    { name: 'AbortError' },
  );
  assert(!calls.some((p) => p.endsWith('/app_avatar/upload')));
});

test('a denied scan, unsafe QR destination or absent verified owner never delivers a credential', async () => {
  for (const register of [
    async () => {
      throw { code: 'access_denied', description: credentials.appSecret };
    },
    async (opts) => {
      opts.onQRCodeReady({ url: 'https://unrelated.test/', expireIn: 200 });
      return registered;
    },
    async () => ({ ...registered, user_info: undefined }),
  ]) {
    const callbacks = [];
    await assert.rejects(
      registerAgentBot(
        {
          ...profile,
          onQRCode: () => callbacks.push('qr'),
          onCredentials: () => callbacks.push('save'),
          onAuthorized: () => callbacks.push('authorized'),
        },
        { register },
      ),
      (e) => !e.message.includes(credentials.appSecret),
    );
    assert.deepEqual(callbacks, []);
  }
});

test('closing before the QR is prepared settles even if the SDK begin HTTP call is still pending', async () => {
  const c = new AbortController();
  const pending = registerAgentBot(
    { ...profile, signal: c.signal, onQRCode: assert.fail, onAuthorized: assert.fail },
    { register: () => new Promise(() => {}) },
  );
  c.abort();
  await assert.rejects(pending, /已取消/);
});

test('newly issued credentials remain recoverable after post-authorization verification fails', async () => {
  let saved;
  await assert.rejects(
    registerAgentBot(
      {
        ...profile,
        onQRCode() {},
        onCredentials(x) {
          saved = x;
        },
        onAuthorized: assert.fail,
      },
      {
        register: async () => registered,
        fetchImpl: mockFetch([], '/tenant/query'),
      },
    ),
    /读取飞书企业失败/,
  );
  assert.deepEqual(saved, credentials);
});
