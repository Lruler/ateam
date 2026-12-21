// Bundle the Chrome cookie import worker as one self-contained CJS file.
//
// electron-vite/rolldown code-splits multiple main entries into the shared
// main chunk, which also pulls in `electron`; a worker_thread must stay on the
// electron-free graph (see apps/desktop/src/main/shell/chrome-cookie-worker.ts).
// esbuild produces a single file that only requires Node built-ins, so it runs
// from out/main in dev and from app.asar.unpacked in the packaged app.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, 'apps/desktop/out/main/chrome-cookie-worker.cjs');

await build({
  entryPoints: [resolve(root, 'apps/desktop/src/main/shell/chrome-cookie-worker.ts')],
  outfile,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  bundle: true,
  // Node built-ins (including node:sqlite) stay external; electron must never
  // appear because chrome-cookies.ts only uses the electron-free routing module.
  external: ['electron'],
  logLevel: 'info',
});

console.log('chrome-cookie-worker bundled:', outfile);
