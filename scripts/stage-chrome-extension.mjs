// Only the six source-controlled extension files belong in the Node CLI and app.
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const extensionFiles = [
  'background.js',
  'manifest.json',
  ...[16, 32, 48, 128].map((n) => `icon-${n}.png`),
];
export function stageExtension(source, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  const staged = mkdtempSync(join(dirname(destination), '.chrome-extension-'));
  try {
    for (const name of extensionFiles) {
      if (!lstatSync(join(source, name)).isFile())
        throw new Error(`Missing regular extension file: ${name}`);
      copyFileSync(join(source, name), join(staged, name));
    }
    rmSync(destination, { recursive: true, force: true });
    renameSync(staged, destination);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!['cli', 'ateam-daemon'].includes(process.argv[2]))
    throw new Error('Expected cli or ateam-daemon');
  const root = fileURLToPath(new URL('..', import.meta.url));
  stageExtension(
    join(root, 'packages/host/src/browser-use/chrome-extension'),
    join(root, 'packages', process.argv[2], 'dist/chrome-extension'),
  );
}
