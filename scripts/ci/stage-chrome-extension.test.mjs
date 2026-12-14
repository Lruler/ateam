import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extensionFiles, stageExtension } from '../stage-chrome-extension.mjs';

test('both extension bundles replace the complete previous tree and ignore unlisted files', () => {
  const root = mkdtempSync(join(tmpdir(), 'ateam-extension-'));
  try {
    const src = join(root, 'src');
    mkdirSync(src);
    for (const name of extensionFiles) writeFileSync(join(src, name), name);
    writeFileSync(join(src, 'developer-notes.md'), 'private');
    for (const pkg of ['cli', 'ateam-daemon']) {
      const dest = join(root, pkg, 'dist/chrome-extension');
      mkdirSync(join(dest, 'stale'), { recursive: true });
      writeFileSync(join(dest, 'stale/debug.txt'), 'private');
      stageExtension(src, dest);
      assert.deepEqual(readdirSync(dest).sort(), [...extensionFiles].sort());
      assert.equal(readFileSync(join(dest, 'manifest.json'), 'utf8'), 'manifest.json');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
