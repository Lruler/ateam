// Pin both the npm archive and the file copied outside the asar. No install scripts.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const version = '0.45.1';
const hashes = {
  'darwin-arm64': [
    '3b7c1c18aaef89fb0f4c0753a175357e7eec76a0b825db81ba573392095a931d',
    '2d066f18d715ef7e89eb5bd4026cd2a266e9532c9e1dcd07fe018bdf87183fc7',
  ],
  'darwin-x64': [
    '31d7a4e26ff66ca5a88ae8ae524cc96d707f32cfc9cbf8a990523f5666cb2cae',
    '8bedfd15ffc822f171ea835272d2afb0524489ecbf1204ea4d52d8c8dcf17e7b',
  ],
};
const platform = process.platform + '-' + process.arch;
if (hashes[platform]) {
  const [archive, exe] = hashes[platform];
  const hash = (b) => createHash('sha256').update(b).digest('hex');
  const dir = fileURLToPath(new URL('../packages/cli/dist/agent-browser/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const target = join(dir, 'agent-browser');
  copyFileSync(new URL('./agent-browser-LICENSE', import.meta.url), join(dir, 'LICENSE'));
  let cached;
  try {
    cached = hash(readFileSync(target));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (cached !== exe) {
    const pkg = 'cli-' + platform;
    const url = `https://registry.npmjs.org/@agent-browser/${pkg}/-/${pkg}-${version}.tgz`;
    const maxBuffer = 48 * 1024 * 1024;
    const bytes = execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '90', url], {
      maxBuffer,
    });
    if (hash(bytes) !== archive) throw Error('agent-browser archive integrity failure');
    const bin = execFileSync('tar', ['-xzOf', '-', 'package/bin/agent-browser'], {
      input: bytes,
      maxBuffer,
    });
    if (hash(bin) !== exe) throw Error('agent-browser binary integrity failure');
    const tmp = target + '.' + process.pid;
    writeFileSync(tmp, bin, { flag: 'wx', mode: 0o755 });
    renameSync(tmp, target);
  }
  console.log('agent-browser', version, platform, 'verified');
}
