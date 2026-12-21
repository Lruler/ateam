// node scripts/test-work-browser.mjs — two Electron launches, one disposable profile.
import { build } from 'esbuild';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { createHash, X509Certificate } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const root = await mkdtemp(join(tmpdir(), 'ateam-browser-test-'));
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/signin') {
    res.setHeader('Set-Cookie', 'sample=1; HttpOnly; Path=/; Max-Age=3600; SameSite=Lax');
    res.writeHead(302, { Location: '/work' });
    res.end();
    return;
  }
  if (!req.headers.cookie?.includes('sample=1')) {
    res.end('<h1>Sign in</h1><a id="login" href="/signin">Continue</a>');
    return;
  }
  if (req.url === '/child') res.end('<h1>Editing record</h1>');
  else if (req.url?.startsWith('/save?')) res.end('OK');
  else
    res.end(`<header>Account A</header><label>Name<input></label>
  <button onclick="fetch('/save?private=hidden').then(r=>r.text()).then(()=>document.querySelector('output').textContent='Saved')">Save</button>
  <script>window.testLog=[];for(const k of ['mousedown','mouseup','click','mousemove','pointerdown'])document.addEventListener(k,e=>testLog.push([e.type,e.target.tagName,e.clientX,e.clientY]),true);</script><output></output><a href="/child" target="_blank">Open record</a>`);
});
let identity;
try {
  // Three loopback origins with a disposable trust pin, no external network or real accounts.
  const keyFile = join(root, 'key.pem');
  const certFile = join(root, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-keyout',
      keyFile,
      '-out',
      certFile,
      '-subj',
      '/CN=login.example.com',
      '-days',
      '1',
    ],
    { stdio: 'ignore' },
  );
  const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]);
  const pin = createHash('sha256')
    .update(new X509Certificate(cert).publicKey.export({ format: 'der', type: 'spki' }))
    .digest('base64');
  let prompts = 0;
  let confirmations = 0;
  const services = ['portal.example.org', 'reports.example.net'];
  identity = secureServer({ key, cert }, (req, res) => {
    const host = req.headers.host.split(':')[0];
    const redirect = (target) => {
      res.writeHead(303, { Location: target });
      res.end();
    };
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (host === 'login.example.com' && ['/0', '/1'].includes(req.url)) {
      if (req.method === 'POST') {
        confirmations++;
        res.setHeader('Set-Cookie', 'demo=1; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600');
      } else if (!req.headers.cookie?.includes('demo=1')) {
        prompts++;
        return res.end('<form method="post"><button id="confirm">Continue to demo</button></form>');
      }
      return redirect('https://' + services[Number(req.url.slice(1))] + ':' + port + '/welcome');
    }
    if (services.includes(host)) {
      if (req.url === '/cookie-import-check')
        return res.end(
          req.headers.cookie?.includes('imported=encrypted-fixture-cookie')
            ? 'Imported session accepted'
            : 'Missing imported session',
        );
      if (req.url === '/' || req.url === '/work')
        return redirect('https://login.example.com:' + port + '/' + services.indexOf(host));
      if (req.url === '/welcome')
        return res.end(
          '<header>Demo account</header><h1>' +
            host +
            '</h1><button onclick="this.textContent=\'Opened\'">View report</button>',
        );
    }
    res.writeHead(404);
    res.end();
  });
  identity.listen(0, '127.0.0.1');
  await once(identity, 'listening');
  const port = identity.address().port;
  const chrome = join(root, 'Library', 'Application Support', 'Google', 'Chrome');
  await mkdir(join(chrome, 'Default'), { recursive: true });
  await Promise.all([
    writeFile(
      join(chrome, 'Local State'),
      JSON.stringify({ profile: { info_cache: { Default: { name: 'Demo Work' } } } }),
    ),
    writeFile(
      join(chrome, 'Default', 'Preferences'),
      JSON.stringify({ homepage: 'https://' + services[0] + ':' + port + '/private' }),
    ),
    writeFile(
      join(chrome, 'Default', 'Bookmarks'),
      JSON.stringify({
        roots: { bar: { children: [{ url: 'https://' + services[1] + ':' + port + '/private' }] } },
      }),
    ),
  ]);
  const dir = join(root, 'apps/desktop');
  await mkdir(dir, { recursive: true });
  await symlink(resolve('packages'), join(root, 'packages'));
  const file = join(dir, 'test.cjs');
  await build({
    entryPoints: ['scripts/work-browser-fixture.ts'],
    outfile: file,
    platform: 'node',
    bundle: true,
    external: ['electron'],
    format: 'cjs',
    logLevel: 'error',
  });
  // Bundle the real worker_threads entry separately; the fixture points the
  // production reader at it via ATEAM_CHROME_COOKIE_WORKER.
  const workerFile = join(dir, 'chrome-cookie-worker.cjs');
  await build({
    entryPoints: ['apps/desktop/src/main/shell/chrome-cookie-worker.ts'],
    outfile: workerFile,
    platform: 'node',
    bundle: true,
    external: ['electron'],
    format: 'cjs',
    logLevel: 'error',
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const electron = createRequire(resolve('apps/desktop/package.json'))('electron');
  for (const phase of ['first', 'restart']) {
    const proc = spawn(
      electron,
      [
        file,
        '--user-data-dir=' + join(root, 'profile'),
        '--no-proxy-server',
        '--host-resolver-rules=' +
          ['sample.example.org', ...services, 'login.example.com']
            .map((host) => 'MAP ' + host + ' 127.0.0.1')
            .join(', ') +
          ', MAP * ~NOTFOUND',
        '--ignore-certificate-errors-spki-list=' + pin,
        '--use-mock-keychain',
      ],
      {
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TEST_ROOT: root,
          TEST_TLS_PORT: String(port),
          TEST_PHASE: phase,
          TEST_PORT: String(server.address().port),
          ATEAM_CHROME_COOKIE_WORKER: workerFile,
        },
        stdio: 'inherit',
        timeout: 45000,
        killSignal: 'SIGKILL',
      },
    );
    const [code] = await once(proc, 'exit');
    assert.equal(code, 0, phase);
    assert.equal(prompts, 1, phase);
    assert.equal(confirmations, 1, phase);
    console.log('Shared sign-in prompts:', prompts, 'confirmations:', confirmations);
  }
} finally {
  identity?.closeAllConnections();
  identity?.close();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
