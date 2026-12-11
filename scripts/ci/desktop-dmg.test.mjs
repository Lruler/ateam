import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { collectDmg, validateInputs } from './desktop-dmg.mjs';

const valid = {
  version: '0.4.9-rc.1',
  remoteUrl: 'https://server.example.com',
};

test('accepts a release version and rejects an invalid version', () => {
  validateInputs(valid);
  validateInputs({ ...valid, version: '0.4.9' });
  for (const version of ['0.4.9-rc.01', '0.4.9-rc/escape', '../0.4.9', '0.4.9\n'])
    assert.throws(() => validateInputs({ ...valid, version }), /version/);
  assert.throws(() => validateInputs({ ...valid, version: 'development' }), /version/);
});

test('missing, credential-bearing, local and non-origin URLs fail before building', () => {
  for (const remoteUrl of [
    undefined,
    '',
    'http://example.com',
    'https://localhost',
    'https://127.0.0.2',
    'https://[::1]',
    'https://user:pass@example.com',
    'https://example.com/api',
    'https://example.com/?token=x',
    'https://example.com/#x',
  ]) {
    assert.throws(() => validateInputs({ ...valid, remoteUrl }));
  }
});

test('collects only each variant DMG with a matching portable SHA256 sidecar', async (t) => {
  const base = resolve('.cache/task-2634-tests');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(resolve(base, 'artifacts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const variant of ['embedded', 'remote-only']) {
    const source = resolve(root, 'apps/desktop', `release-ci-${variant}`);
    await mkdir(source, { recursive: true });
    await assert.rejects(collectDmg(root, variant, valid.version), /exactly one/);
    await writeFile(resolve(source, 'builder-name.dmg'), '');
    await assert.rejects(collectDmg(root, variant, valid.version), /Empty/);
    const bytes = Buffer.from(`DMG fixture: ${variant}`);
    await writeFile(resolve(source, 'builder-name.dmg'), bytes);
    await writeFile(resolve(source, 'do-not-upload.zip'), 'zip');
    await writeFile(resolve(source, 'extra.dmg'), bytes);
    await assert.rejects(collectDmg(root, variant, valid.version), /exactly one/);
    await rm(resolve(source, 'extra.dmg'));
    const output = resolve(root, '.cache/desktop-dmg', variant);
    await collectDmg(root, variant, valid.version);
    const name = `Ateam-0.4.9-rc.1-${variant}-arm64.dmg`;
    assert.deepEqual((await readdir(output)).sort(), [name, `${name}.sha256`].sort());
    assert.deepEqual(await readFile(resolve(output, name)), bytes);
    assert.equal(
      await readFile(resolve(output, `${name}.sha256`), 'utf8'),
      `${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`,
    );
    await assert.rejects(collectDmg(root, variant, valid.version), /must be empty/);
  }
  await assert.rejects(collectDmg(root, '../other', valid.version), /Unknown/);
});
