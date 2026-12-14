import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  capabilityTreeDigest,
  verifyCapabilityTree,
} from '../../scripts/agent-capability-tree.mjs';
import { bundleNotices } from '../../scripts/bundle-notices.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const repository = resolve(root, '../..');
const out = join(root, 'artifacts');
const stagedCapabilities = join(root, 'dist/agent-capabilities');
const archiveCapabilities = 'package/dist/agent-capabilities';

function verifyCapabilityManifest(source, runtime) {
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
  const required = ['frontend', 'backend', 'qa'];
  if (manifest.schemaVersion !== 1) throw new Error('Invalid agent capability manifest version');
  for (const role of required) {
    const skills = manifest.packages?.[role]?.skills;
    if (!Array.isArray(skills) || !skills.length) {
      throw new Error(`Missing capability package skills: ${role}`);
    }
    for (const name of skills) {
      if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
        throw new Error(`Invalid skill name in capability package ${role}`);
      }
      accessSync(join(source, 'skills', name, 'SKILL.md'), constants.R_OK);
    }
  }
  if (runtime) runtime.validatePrivateManifest(source, manifest);
  else if (Object.values(manifest.packages).some((pack) => pack.mcp !== undefined)) {
    throw new Error('Community capabilities must not declare a bundled MCP runtime');
  }
}

export function packRelease({
  capabilitySource = join(repository, 'resources/community-capabilities'),
  runtime,
} = {}) {
  mkdirSync(out, { recursive: true });
  for (const name of ['LICENSE', 'NOTICE']) copyFileSync(join(repository, name), join(root, name));

  // Stage the canonical release assets. Desktop and the standalone daemon
  // use the same copy, regardless of the build machine's installed tools or profile.
  capabilityTreeDigest(capabilitySource);
  verifyCapabilityManifest(capabilitySource, runtime);
  const staging = mkdtempSync(join(root, 'dist/.agent-capabilities-'));
  try {
    const copy = join(staging, 'agent-capabilities');
    cpSync(capabilitySource, copy, { recursive: true });
    if (runtime && process.platform === 'darwin' && process.arch === 'arm64')
      runtime.addPinnedRuntime(copy);
    verifyCapabilityTree(capabilitySource, copy, { skipGeneratedRuntime: Boolean(runtime) });
    rmSync(stagedCapabilities, { recursive: true, force: true });
    renameSync(copy, stagedCapabilities);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  const inputs = [
    ['daemon', 'host'],
    ['cli', 'cli'],
  ].flatMap(([bundle, cwd]) => {
    const meta = JSON.parse(readFileSync(join(root, 'dist', bundle + '.meta.json'), 'utf8'));
    return Object.keys(meta.inputs).map((path) => resolve(root, '..', cwd, path));
  });
  writeFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), bundleNotices(inputs, repository));

  const target = join(out, 'ateam-daemon.tgz');
  const packaging = mkdtempSync(join(out, '.package-'));
  try {
    const [packed] = JSON.parse(
      execFileSync(
        'npm',
        ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', packaging],
        { cwd: root, encoding: 'utf8' },
      ),
    );
    const candidate = join(packaging, packed.filename);
    const extracted = join(packaging, 'unpacked');
    mkdirSync(extracted);
    execFileSync('tar', ['-xzf', candidate, '-C', extracted, archiveCapabilities]);
    const digest = verifyCapabilityTree(stagedCapabilities, join(extracted, archiveCapabilities));
    renameSync(candidate, target);
    console.log(`[package] agent capabilities match sha256 ${digest} in daemon tarball`);
  } finally {
    rmSync(packaging, { recursive: true, force: true });
  }
  console.log(target);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  packRelease();
}
