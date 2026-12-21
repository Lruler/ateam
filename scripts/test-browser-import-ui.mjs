// Supply Playwright through NODE_PATH. Chromium runs with a disposable profile.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = resolve('packages/app-ui');
const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client';
    import {BrowserAccounts} from './src/features/local-preview/browser-sidebar';
    import {configurePlatform} from './src/platform';
    import {setLocalePreference} from './src/lib/i18n';
    setLocalePreference(window.lang);
    const site="https://reports.example.org:8443";
    const sites=[site,...Array.from({length:9},(_,i)=>"https://s"+(i+2)+".example.org")];
    let data={supported:true,active:"old",profiles:[{name:"Old",id:"old",sites:[]}]};
    const browser={setup:async cmd=>{
      if(cmd.kind==="sources") return {supported:true,sources:[{id:"Default",name:"Work"}]};
      if(cmd.kind==="preview_import") {
        if(window.fail==="cancel") await new Promise(resolve=>window.release=resolve);
        if(window.fail==="throw") throw Error("preview unavailable");
        return {importPreview:{source:"Default",startup:[site],bookmarks:[],frequent:[],cookieSites:cmd.cookies ? sites.slice(1) : [],
          cookiesUnavailable:cmd.cookies && window.fail==="cookie",historyUnavailable:cmd.history && window.fail==="history"}};
      }
      if(cmd.kind==="open") {
        window.opened={url:cmd.site,id:cmd.id};
      }
      if(cmd.kind==="import") {
        window.saves++;
        data={...data,active:"new",profiles:[{name:"Work",id:"new",sites:cmd.sites}],cookieImport:{imported:1,skipped:0,failed:0}};
      }
      return data;
    }};
    configurePlatform({browser});
    const render=visible=>createRootRef.render(<BrowserAccounts visible={visible} open={(url,id)=>{window.opened={url,id}}}/>);
    const createRootRef=createRoot(document.getElementById('mount'));
    window.show=render;
    render(true);
  `,
  },
  tsconfig: join(root, 'tsconfig.json'),
  jsx: 'automatic',
  bundle: true,
  write: false,
  outdir: 'out',
  loader: { '.png': 'dataurl' },
  define: { 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'synthetic',
      setup(b) {
        b.onResolve({ filter: /agents\/hooks\/hooks|^\.\.\/hooks\/hooks$/ }, () => ({
          path: 'agents',
          namespace: 'fixture',
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export const useAgents=()=>({data:[{id:"A",name:"Alice"}]})',
        }));
      },
    },
  ],
});
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-first-run', '--disable-background-networking', '--use-mock-keychain'],
});
const output = process.env.ATEAM_UI_EVIDENCE;
if (output) await mkdir(output, { recursive: true });
async function openPage(lang, mode) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 620 },
    colorScheme: lang === 'zh' ? 'dark' : 'light',
  });
  page.setDefaultTimeout(3500);
  page.on('pageerror', (err) => console.error(err.message));
  await page.route('**/*', (route) => route.abort());
  await page.route('http://127.0.0.1/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
  await page.goto('http://127.0.0.1/');
  await page.setContent(
    '<style>*{box-sizing:border-box}body{margin:0;font:14px system-ui;color:CanvasText;background:Canvas;color-scheme:light dark}button{cursor:pointer}svg{width:16px}</style><div class="browser-home" style="height:100vh"><div id="mount" class="browser-start"></div></div>',
  );
  await page.evaluate(
    ([lang, mode]) => Object.assign(window, { lang, fail: mode, saves: 0 }),
    [lang, mode],
  );
  for (const file of bundle.outputFiles)
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  return page;
}
async function openSiteFromProfile(page) {
  await page.locator('.browser-import-trigger').first().click();
  const details = page.locator('.browser-sources details');
  await details.locator('summary').click();
  await details.locator('button').filter({ hasText: 'reports.example.org:8443' }).click();
}
try {
  for (const lang of ['zh', 'en']) {
    const label = {
      custom: lang === 'zh' ? '自定义选择' : 'Customize',
      retry: lang === 'zh' ? '重试' : 'Retry',
      done: lang === 'zh' ? '返回搜索页' : 'Back to search',
      more: lang === 'zh' ? '更多站点' : 'More sites',
    };
    for (const mode of [
      'open',
      'explicit',
      'escape',
      'nested',
      'collapse',
      'cookie',
      'history',
      'throw',
      'deselect',
    ]) {
      const page = await openPage(lang, mode === 'deselect' ? 'cookie' : mode);
      if (mode === 'nested') {
        await page.locator('.browser-import-trigger').first().click();
        await page
          .locator('.browser-sources')
          .getByRole('button', {
            name: lang === 'zh' ? '从 Chrome 导入' : 'Import from Chrome',
            exact: true,
          })
          .click();
      } else await page.locator('.browser-import-trigger').last().click();
      await page.getByRole('button', { name: label.custom, exact: true }).click();
      const check = page.locator('.chrome-check input');
      const next = page.locator('.chrome-import-actions button').last();
      if (mode !== 'throw') {
        await check.nth(mode === 'history' ? 0 : 1).check();
        await page.locator('.chrome-sites input').first().check();
      }
      if (['cookie', 'history', 'throw'].includes(mode)) {
        const retry = page.getByRole('button', { name: label.retry, exact: true });
        await retry.waitFor();
        assert.ok(await next.isDisabled());
        assert.ok(await page.locator('p[role=status],p[role=alert]').count());
        if (output) await page.screenshot({ path: join(output, lang + '-' + mode + '.png') });
        await page.evaluate(() => (window.fail = ''));
        await retry.click();
        await page.locator('.chrome-sites input').first().check();
      }
      if (mode === 'deselect') {
        await page.getByRole('button', { name: label.retry, exact: true }).waitFor();
        assert.ok(await next.isDisabled());
        await check.nth(1).uncheck();
        await page.locator('.chrome-sites input').first().check();
      }
      await next.click();
      if (mode === 'explicit')
        await page
          .locator('.chrome-import select')
          .first()
          .selectOption('https://reports.example.org:8443');
      await page.locator('.chrome-import-actions button').last().click();
      const done = page.locator('.chrome-import button').last();
      await page.locator('.chrome-import div[role=status]').waitFor();
      assert.ok(await done.evaluate((el) => el === document.activeElement));
      assert.equal(
        await done.textContent(),
        mode === 'explicit' ? (lang === 'zh' ? '打开网站' : 'Open site') : label.done,
      );
      assert.equal(await page.evaluate(() => window.saves), 1);
      assert.equal(await page.evaluate(() => window.opened), undefined);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
      assert.match(await page.locator('.browser-import-trigger').first().textContent(), /Work/);
      if (mode === 'open' || mode === 'explicit') await done.click();
      else if (mode === 'collapse') {
        await page.evaluate(() => window.show(false));
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        await page.evaluate(() => window.show(true));
      } else await page.keyboard.press('Escape');
      assert.equal(await page.locator('.browser-shortcut').count(), 0);
      assert.equal(await page.getByRole('button', { name: label.more }).count(), 0);
      if (mode === 'escape')
        await page.waitForFunction(() =>
          document.activeElement?.classList.contains('browser-import-trigger'),
        );
      if (mode !== 'explicit') await openSiteFromProfile(page);
      assert.deepEqual(await page.evaluate(() => window.opened), {
        id: 'new',
        url: 'https://reports.example.org:8443',
      });
      if (output && mode === 'escape')
        await page.screenshot({ path: join(output, lang + '-saved.png') });
      console.log(lang, mode, 'OK');
      await page.close();
    }
    for (const cancel of ['escape', 'collapse']) {
      const delayed = await openPage(lang, 'cancel');
      await delayed.locator('.browser-import-trigger').last().click();
      await delayed.locator('.chrome-quick-submit').click();
      await delayed.waitForFunction(() => !!window.release);
      if (cancel === 'collapse') await delayed.evaluate(() => window.show(false));
      else await delayed.keyboard.press('Escape');
      await delayed.locator('.chrome-import').waitFor({ state: 'detached' });
      await delayed.evaluate(() => window.release());
      assert.equal(await delayed.evaluate(() => window.saves), 0);
      assert.match(await delayed.locator('.browser-import-trigger').first().textContent(), /Old/);
      console.log(lang, 'cancel before preview', cancel, 'OK');
      await delayed.close();
    }
    const page = await openPage(lang, '');
    await page.locator('.browser-import-trigger').last().click();
    await page.locator('.chrome-quick-submit').click();
    await page.locator('.chrome-import div[role=status]').waitFor();
    const done = page.locator('.chrome-import button').last();
    assert.equal(await done.textContent(), label.done);
    assert.equal(await page.evaluate(() => window.saves), 1);
    assert.equal(await page.evaluate(() => window.opened), undefined);
    await done.click();
    assert.equal(await page.evaluate(() => window.opened), undefined);
    assert.equal(await page.locator('.browser-shortcut').count(), 0);
    assert.equal(await page.getByRole('button', { name: label.more }).count(), 0);
    if (output) await page.screenshot({ path: join(output, lang + '-quick.png') });
    await openSiteFromProfile(page);
    assert.deepEqual(await page.evaluate(() => window.opened), {
      id: 'new',
      url: 'https://reports.example.org:8443',
    });
    console.log(lang, 'quick OK');
    await page.close();
  }
} finally {
  await browser.close();
}
