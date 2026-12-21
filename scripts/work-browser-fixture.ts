import { app, BrowserWindow, webContents, session } from 'electron';
import { mkdirSync } from 'node:fs';
import { createCipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { WorkProfiles } from '../apps/desktop/src/main/shell/browser-profiles';
import {
  readChromeCookies,
  writeChromeCookies,
} from '../apps/desktop/src/main/shell/chrome-cookies';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { registerBrowser } from '../apps/desktop/src/main/shell/browser';
import { BrowserResultSchema } from '../packages/shared/src/browser-task';

const root = process.env.TEST_ROOT!;
app.setPath('home', root);
app.setPath('userData', root);
app.setPath('sessionData', root);
app.dock?.hide();
async function run() {
  await app.whenReady();
  assert.equal(app.getPath('home'), root);
  const window = new BrowserWindow({ show: false });
  await window.loadURL('data:text/html,fixture');
  const handlers: Record<string, Function> = {};
  const ipc = {
    handle: (key: string, fn: Function) => {
      handlers[key] = fn;
    },
    on() {},
  };
  const browser = registerBrowser(
    ipc,
    () => window,
    () => true,
    () => [],
    join(root, 'receipts'),
    () => 'fixture-user',
  );
  const panel = (cmd: object) => handlers['browser:panel'](null, cmd);
  const setup = (cmd: object) => handlers['browser:setup'](null, cmd);
  const call = async (command: any, agentId = 'A', conversationId = 'c') => {
    const result = await browser.handle({
      runtimeId: 'test',
      conversationId,
      agentId,
      preview: crypto.randomUUID(),
      action: { kind: 'browser', command },
    });
    if (result.kind !== 'browser') throw Error(JSON.stringify(result));
    console.log(command.op, result.result.status, result.result.effect ?? '-', result.result.tabs);
    return BrowserResultSchema.parse(result.result);
  };
  const url = 'http://sample.example.org:' + process.env.TEST_PORT + '/work';
  const start = { op: 'start', access: 'signed_in', intent: 'interact', url };
  const key = (r: any) => ({ taskId: r.taskId, controlEpoch: r.controlEpoch });
  const version = (r: any) => ({ ...key(r), pageVersion: r.pageVersion });
  const finish = (r: any) => panel({ type: 'control', action: 'finish', ...key(r) });
  const status = await setup({ kind: 'profiles' });
  assert.ok(status.available);
  try {
    let first = await call(start);
    const taskId = first.taskId;
    if (process.env.TEST_PHASE === 'first') {
      assert.equal(first.status, 'profile');
      await panel({ type: 'authorize', ...key(first), remember: true, profileId: status.active });
      first = await call({ op: 'resume', taskId });
      assert.equal(first.status, 'login');
      assert.equal(first.owner, 'user');
      assert.equal((await call({ op: 'screenshot', taskId })).jpeg, undefined);
      const pending = call({ op: 'resume', taskId, waitMs: 8000 });
      await panel({
        type: 'mount',
        ...key(first),
        bounds: { x: 0, y: 0, width: 800, height: 600 },
      });
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === url)!;
      // A simulated identity provider only within this disposable session.
      const provider = 'https://login.example.org/authorize';
      wc.session.protocol.handle(
        'https',
        () =>
          new Response('<h1>Test provider</h1>', {
            headers: { 'content-type': 'text/html' },
          }),
      );
      const popup = () => wc.executeJavaScript('Boolean(window.open("' + provider + '","_blank"))');
      assert.equal(await popup(), false);
      wc.emit('before-mouse-event', { preventDefault() {} }, { type: 'mouseDown' });
      assert.equal(await popup(), true);
      const child = webContents
        .getAllWebContents()
        .find((candidate) => candidate !== wc && candidate.session === wc.session);
      assert.ok(child && !child.debugger.isAttached());
      assert.equal((await call({ op: 'snapshot', taskId })).snapshot, undefined);
      await assert.rejects(
        () => panel({ type: 'control', action: 'return', ...key(first) }),
        /login_in_progress/,
      );
      BrowserWindow.fromWebContents(child)!.destroy();
      wc.session.protocol.unhandle('https');
      console.log('Human-only sign-in popup, isolated from task, return guarded OK');
      // Simulate the human following the sign-in link while the agent is paused.
      await wc.executeJavaScript("document.getElementById('login').click()");
      for (let i = 0; i < 50; i++) {
        await wait(80);
        if (
          await wc.executeJavaScript("Boolean(document.querySelector('button'))").catch(() => false)
        )
          break;
      }
      await panel({ type: 'control', action: 'return', ...key(first) });
      first = await pending;
    }
    assert.equal(first.status, 'ready');
    assert.match(first.snapshot!, /Account A/);
    const fill = await call({
      op: 'act',
      ...version(first),
      action: 'fill',
      ref: first.snapshot!.match(/textbox.*?ref=(e\d+)/)![1],
      text: 'Sample',
      operationId: 'edit',
    });
    assert.match(fill.snapshot!, /Sample/);
    const save = await call({
      op: 'act',
      ...version(fill),
      action: 'click',
      ref: fill.snapshot!.match(/button.*?ref=(e\d+)/)![1],
      operationId: 'save',
      expectText: 'Saved',
    });
    if (save.effect !== 'confirmed')
      console.log(
        'local fixture',
        save,
        await webContents
          .getAllWebContents()
          .find((w) => w.getURL() === url)
          ?.executeJavaScript('({state:document.visibilityState,log:window.testLog})'),
      );
    assert.equal(save.effect, 'confirmed');
    const image = await call({ op: 'screenshot', taskId });
    assert.ok(image.jpeg && Buffer.from(image.jpeg, 'base64').length > 1000);
    const activity = await call({ op: 'activity', taskId });
    assert.ok(activity.activity?.some((r) => r.status === 200));
    assert.ok(!JSON.stringify(activity).includes('private'));
    await call({
      op: 'act',
      ...version(save),
      action: 'click',
      ref: save.snapshot!.match(/link.*?ref=(e\d+)/)![1],
      operationId: 'popup',
    });
    let parent = await call({ op: 'snapshot', taskId });
    for (let i = 0; i < 10 && parent.tabs !== 2; i++) {
      await wait(80);
      parent = await call({ op: 'snapshot', taskId });
    }
    assert.equal(parent.tabs, 2);
    const child = await call({ op: 'tab', index: 1, ...version(parent) });
    assert.match(child.snapshot!, /Editing record/);
    const back = await call({ op: 'tab', index: 0, ...version(child) });
    assert.match(back.snapshot!, /Sample/);
    await finish(back);
    const reused = await call(start);
    assert.equal(reused.status, 'ready');
    assert.doesNotMatch(reused.snapshot!, /Sample/);
    assert.equal((await call(start, 'B')).status, 'profile');
    await assert.rejects(() => setup({ kind: 'clear', id: status.active }), /profile_busy/);
    await finish(reused);
    const id = crypto.randomUUID();
    const browse = (cmd: object) => handlers['browser:sidebar'](null, { id, ...cmd });
    await assert.rejects(async () => browse({ op: 'navigate', url: 'file:///tmp/not-a-site' }));
    await assert.rejects(async () => browse({ op: 'navigate', url: 'http://localhost:3000' }));
    await browse({ op: 'navigate', url, profileId: status.active });
    await browse({ op: 'mount', bounds: { x: 0, y: 0, width: 400, height: 500 } });
    async function waitForPage(href: string) {
      for (let n = 0; n < 100; n++) {
        const wc = webContents
          .getAllWebContents()
          .find((w) => w.getURL() === href && !w.isLoadingMainFrame());
        if (wc) return wc;
        await wait(50);
      }
      throw Error('sidebar navigation failed');
    }
    const personal = await waitForPage(url);
    assert.equal(personal.debugger.isAttached(), false);
    assert.equal(
      await personal.executeJavaScript('document.querySelector("header").innerText'),
      'Account A',
    );
    const current = { op: 'start', access: 'current_page', intent: 'interact' };
    const offer = async () => {
      const request = await call(current);
      assert.equal(request.status, 'select');
      assert.equal(request.backend, 'embedded');
      assert.equal(request.origin, '');
      assert.equal(request.snapshot, undefined);
      assert.equal(personal.debugger.isAttached(), false);
      const entries = (await panel({ type: 'list', conversationId: 'c' })).tasks;
      const choice = entries.find((entry: any) => entry.taskId === request.taskId).sidebar;
      assert.equal(choice.origin, new URL(url).origin);
      return { type: 'bind_sidebar', ...key(request), key: choice.key };
    };
    const old = await offer();
    await personal.executeJavaScript("history.pushState(null, '', '#draft')");
    await assert.rejects(() => panel(old), /stale_page/);
    assert.equal(personal.debugger.isAttached(), false);
    const staleRequest = await call({ op: 'resume', taskId: old.taskId });
    assert.equal(staleRequest.status, 'select');
    await finish(staleRequest);
    await personal.executeJavaScript("document.querySelector('input').value = 'Original draft'");
    const share = await offer();
    const resumed = call({ op: 'resume', taskId: share.taskId, waitMs: 8000 });
    await panel(share);
    const shared = await resumed;
    assert.match(shared.snapshot!, /Original draft/);
    assert.equal(personal.debugger.isAttached(), true);
    await assert.rejects(async () => browse({ op: 'reload' }), /page_shared/);
    await personal.executeJavaScript(
      "setTimeout(()=>document.querySelector('output').innerText='Loaded later', 300)",
    );
    const delayed = await call({
      op: 'snapshot',
      taskId: share.taskId,
      waitForText: 'Loaded later',
    });
    assert.equal(delayed.matched, true);
    assert.match(delayed.snapshot!, /Loaded later/);
    const edit = await call({
      op: 'act',
      ...version(delayed),
      action: 'fill',
      operationId: 'original',
      ref: delayed.snapshot!.match(/textbox.*?ref=(e\d+)/)![1],
      text: 'Updated draft',
    });
    assert.match(edit.snapshot!, /Updated draft/);
    await panel({ type: 'control', action: 'take', ...key(edit) });
    const paused = await call({ op: 'snapshot', taskId: share.taskId });
    assert.equal(paused.snapshot, undefined);
    assert.equal(paused.owner, 'user');
    await panel({ type: 'control', action: 'return', ...key(paused) });
    const ended = await call({ op: 'finish', taskId: share.taskId });
    assert.equal(ended.status, 'finished');
    assert.equal(personal.debugger.isAttached(), false);
    assert.equal(
      await personal.executeJavaScript("document.querySelector('input').value"),
      'Updated draft',
    );
    assert.equal(personal.getURL(), url + '#draft');
    console.log(
      'Original tab consent, changed document rejection, handback, wait, edit, detach and retained draft OK',
    );
    const childUrl = new URL('/child', url).href;
    await browse({ op: 'navigate', url: childUrl });
    assert.equal(await waitForPage(childUrl), personal);
    await browse({ op: 'back' });
    await waitForPage(url + '#draft');
    await browse({ op: 'forward' });
    await waitForPage(childUrl);
    await browse({ op: 'mount', bounds: null });
    await assert.rejects(() => setup({ kind: 'clear', id: status.active }), /profile_busy/);
    await browse({ op: 'close' });
    console.log('Sidebar using active profile, manual-only navigation, history and isolation OK');
    const anon = await call({ ...start, access: 'public', intent: 'read', isolated: true });
    assert.equal(anon.status, 'login');
    await finish(anon);
    if (process.env.TEST_PHASE === 'restart') {
      await setup({ kind: 'clear', id: status.active });
      const cleared = await call(start);
      assert.equal(cleared.status, 'profile');
      await panel({
        type: 'authorize',
        ...key(cleared),
        remember: false,
        profileId: status.active,
      });
      assert.equal((await call({ op: 'resume', taskId: cleared.taskId })).status, 'login');
    }
    const port = process.env.TEST_TLS_PORT;
    const portal = 'https://portal.example.org:' + port;
    const reports = 'https://reports.example.net:' + port;
    const sites = [portal, reports];
    let profile;
    if (process.env.TEST_PHASE === 'first') {
      const db = new DatabaseSync(
        join(root, 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'History'),
      );
      try {
        db.exec(
          "CREATE TABLE urls(url TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER); INSERT INTO urls VALUES('https://other.example.net/private',8,1,0)",
        );
      } finally {
        db.close();
      }
      const preview = await setup({ kind: 'preview_import', source: 'Default', history: false });
      assert.deepEqual(preview.importPreview, {
        source: 'Default',
        bookmarks: [reports],
        startup: [portal],
        frequent: [],
      });
      const expanded = await setup({ kind: 'preview_import', source: 'Default', history: true });
      assert.deepEqual(expanded.importPreview.frequent, ['https://other.example.net']);
      const cookieDir = join(
        root,
        'Library',
        'Application Support',
        'Google',
        'Chrome',
        'Default',
        'Network',
      );
      mkdirSync(cookieDir);
      const cookies = new DatabaseSync(join(cookieDir, 'Cookies'));
      try {
        cookies.exec(`CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES('version','24');
          CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB,
            path TEXT, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER,
            is_persistent INTEGER, expires_utc INTEGER, top_frame_site_key TEXT);`);
        const add = cookies.prepare("INSERT INTO cookies VALUES(?,?,?,X'',?,1,1,1,?,?,?)");
        const expires = BigInt(Math.floor(Date.now() / 1000) + 3600 + 11644473600) * 1000000n;
        add.run('reports.example.net', 'reports', 'report-session', '/', 1, expires, '');
        add.run('portal.example.org', 'imported', 'fixture-cookie', '/', 1, expires, '');
        add.run('.example.org', 'shared', 'parent-cookie', '/', 1, expires, '');
        add.run('portal.example.org', '__Host-session', 'temporary', '/', 0, 0n, '');
        add.run('unselected.example.org', 'unselected', 'excluded', '/', 1, expires, '');
        add.run(
          'portal.example.org',
          'partitioned',
          'excluded',
          '/',
          1,
          expires,
          'https://elsewhere.example.com',
        );
      } finally {
        cookies.close();
      }
      const result = await setup({
        kind: 'import',
        cookies: true,
        source: 'Default',
        sites,
        access: { agentId: 'A', intent: 'interact', sites },
      });
      profile = result.active;
      assert.deepEqual(result.cookieImport, { imported: 4, skipped: 1, failed: 0 });
      const store = new WorkProfiles(join(root, 'browser-profiles'), 'fixture-user', 'unused');
      const importedSession = session.fromPartition(store.partition(profile));
      const importedCookies = await importedSession.cookies.get({});
      assert.equal(importedCookies.length, 4);
      assert.equal(importedCookies.find((cookie) => cookie.name === 'imported')?.hostOnly, true);
      assert.equal(
        importedCookies.find((cookie) => cookie.name === 'shared')?.domain,
        '.example.org',
      );
      assert.equal(
        importedCookies.find((cookie) => cookie.name === '__Host-session')?.session,
        true,
      );
      assert.equal(
        (
          await session
            .fromPartition(store.partition(status.active))
            .cookies.get({ name: 'imported' })
        ).length,
        0,
      );
      assert.ok(!JSON.stringify(result).includes('fixture-cookie'));
      // Exercise encrypted Chrome data through the real Electron cookie store.
      // Only this fixture supplies its synthetic key; the system keychain is never queried.
      const cookieKey = pbkdf2Sync('fixture-key', 'saltysalt', 1003, 16, 'sha1');
      const cipher = createCipheriv('aes-128-cbc', cookieKey, Buffer.alloc(16, 32));
      const clear = Buffer.concat([
        createHash('sha256').update('portal.example.org').digest(),
        Buffer.from('encrypted-fixture-cookie'),
      ]);
      const encrypted = Buffer.concat([Buffer.from('v10'), cipher.update(clear), cipher.final()]);
      const sourceDb = new DatabaseSync(join(cookieDir, 'Cookies'));
      try {
        sourceDb
          .prepare("UPDATE cookies SET value = '', encrypted_value = ? WHERE name = 'imported'")
          .run(encrypted);
      } finally {
        sourceDb.close();
      }
      cookieKey.fill(0);
      const batch = await readChromeCookies(
        join(cookieDir, '..', '..'),
        'Default',
        sites,
        async () => Buffer.from('fixture-key'),
      );
      assert.deepEqual(await writeChromeCookies(batch, importedSession.cookies, () => {}), {
        imported: 4,
        skipped: 1,
        failed: 0,
      });
      assert.equal(result.connected, false);
      assert.notEqual(profile, status.active);
      assert.deepEqual(result.profiles.find((p: any) => p.id === profile).sites, sites);
      await browse({ op: 'navigate', url: portal + '/', profileId: profile });
      await browse({ op: 'mount', bounds: { x: 0, y: 0, width: 400, height: 500 } });
      const signIn = await waitForPage('https://login.example.com:' + port + '/0');
      assert.equal(signIn.debugger.isAttached(), false);
      await signIn.executeJavaScript('document.getElementById("confirm").click()');
      await setup({ kind: 'preview_import', source: 'Default', history: false });
      await assert.rejects(
        () => setup({ kind: 'import', source: 'Default', sites, cookies: true }),
        /profile_busy/,
      );
      const welcome = await waitForPage(portal + '/welcome');
      assert.equal(welcome.debugger.isAttached(), false);
      await welcome.session.cookies.flushStore();
      await browse({ op: 'close' });
    } else {
      profile = status.profiles.find((row: any) => row.name === 'Demo Work').id;
      assert.equal((await setup({ kind: 'choose', id: profile })).connected, false);
      const store = new WorkProfiles(join(root, 'browser-profiles'), 'fixture-user', 'unused');
      const cookies = await session
        .fromPartition(store.partition(profile))
        .cookies.get({ name: 'imported' });
      assert.equal(cookies[0]?.value, 'encrypted-fixture-cookie');
      console.log('Imported cookies persisted across Electron restart; profile isolation OK');
    }
    await browse({ op: 'navigate', url: portal + '/cookie-import-check', profileId: profile });
    const cookiePage = await waitForPage(portal + '/cookie-import-check');
    assert.match(
      await cookiePage.executeJavaScript('document.body.textContent'),
      /Imported session accepted/,
    );
    await browse({ op: 'close' });
    console.log('Decrypted imported cookie accepted by the HTTPS server:', process.env.TEST_PHASE);
    const report = { ...start, url: reports + '/work' };
    const otherChat = 'demo-' + process.env.TEST_PHASE;
    const loaded = await call(report, 'A', otherChat);
    assert.equal(loaded.status, 'ready', JSON.stringify(loaded));
    assert.equal(loaded.backend, 'embedded');
    assert.match(loaded.snapshot!, /Demo account/);
    assert.match(loaded.snapshot!, /reports\.example\.net/);
    const opened = await call(
      {
        op: 'act',
        ...version(loaded),
        action: 'click',
        ref: loaded.snapshot!.match(/button.*?ref=(e\d+)/)![1],
        expectText: 'Opened',
        operationId: 'view',
      },
      'A',
      otherChat,
    );
    assert.equal(opened.effect, 'confirmed');
    await finish(opened);
    for (const [requested, who] of [
      [report, 'B'],
      [{ ...report, expectedAccount: 'Somebody' }, 'A'],
    ] as const) {
      const denied = await call(requested, who, otherChat);
      assert.equal(denied.status, 'profile');
      await finish(denied);
    }
    if (process.env.TEST_PHASE === 'restart') {
      await setup({ kind: 'revoke', id: profile });
      const denied = await call(report, 'A', otherChat);
      assert.equal(denied.status, 'profile');
      await finish(denied);
    }
    await setup({ kind: 'choose', id: status.active });
    console.log(
      'Local Chrome site selection, one in-app demo sign-in, second origin, separate chat and automatic click OK',
    );
    console.log(
      process.env.TEST_PHASE,
      'OK: grants, sign-in, real fill/click, screenshot, activity, popup, separate agent and anonymous page',
    );
  } finally {
    await browser.reset();
    window.destroy();
  }
}
run().then(
  () => app.quit(),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
