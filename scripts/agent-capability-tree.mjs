import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const generatedRuntimeFiles = new Set([
  'promotion-e2e/npm-runtime-darwin-arm64.tgz',
  'promotion-e2e/npm-runtime-darwin-arm64.sha256',
]);

export function capabilityTreeDigest(root, { skipGeneratedRuntime = false } = {}) {
  const hash = createHash('sha256');
  let files = 0;

  function visit(path, relative) {
    const status = lstatSync(path);
    if (status.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (name.startsWith('.'))
          throw new Error(`Unexpected hidden capability file: ${join(path, name)}`);
        const child = relative === '' ? name : `${relative}/${name}`;
        if (!skipGeneratedRuntime || !generatedRuntimeFiles.has(child))
          visit(join(path, name), child);
      }
    } else if (status.isFile() && relative !== '') {
      const content = createHash('sha256').update(readFileSync(path)).digest('hex');
      const executable = Boolean(status.mode & 0o111);
      hash.update(JSON.stringify([relative, executable, content]) + '\n');
      files++;
    } else {
      throw new Error(`Expected a regular capability entry: ${path}`);
    }
  }

  visit(root, '');
  if (!files) throw new Error(`Capability bundle is empty: ${root}`);
  return hash.digest('hex');
}

export function verifyCapabilityTree(source, packaged, options) {
  const expected = capabilityTreeDigest(source);
  const actual = capabilityTreeDigest(packaged, options);
  if (actual !== expected) {
    throw new Error(`Packaged capabilities differ from ${source}: ${packaged}`);
  }
  return actual;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , source, packaged] = process.argv;
  if (!source || !packaged) throw new Error('Usage: agent-capability-tree.mjs <source> <packaged>');
  console.log(
    `[package] agent capabilities match sha256 ${verifyCapabilityTree(source, packaged)}`,
  );
}
