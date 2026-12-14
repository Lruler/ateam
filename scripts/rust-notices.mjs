// Collect the upstream notices shipped with the locked backend dependencies.
// Cargo filters the dependency graph for the platform used to build the sidecar.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [target, output] = process.argv.slice(2);
if (!target || !output) throw new Error('Usage: node scripts/rust-notices.mjs <target> <output>');
const root = fileURLToPath(new URL('../', import.meta.url));
const meta = JSON.parse(
  execFileSync(
    'cargo',
    ['metadata', '--locked', '--offline', '--filter-platform', target, '--format-version', '1'],
    {
      cwd: join(root, 'rust'),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    },
  ),
);
const reports = [];
for (const crate of meta.packages
  .filter((p) => p.source)
  .sort((a, b) => a.id.localeCompare(b.id))) {
  const dir = dirname(crate.manifest_path);
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!/^(?:licen[sc]es?|copying|notice|unlicense|copyright)(?:$|[-_.])/i.test(entry.name))
      continue;
    if (entry.isFile()) files.push(entry.name);
    if (entry.isDirectory()) {
      for (const e of readdirSync(join(dir, entry.name), { withFileTypes: true })) {
        if (e.isFile()) files.push(join(entry.name, e.name));
      }
    }
  }
  const notices = files
    .sort()
    .map((name) => name + '\n' + readFileSync(join(dir, name), 'utf8').trim());
  if (
    !notices.length &&
    ['garde', 'garde_derive'].includes(crate.name) &&
    crate.version === '0.23.0'
  ) {
    // These two archives omit their workspace license. Exact upstream commit:
    // https://github.com/jprochazk/garde/blob/64dc05aa9cabb58219c0779acc9b95d8b0a4906a/LICENSE-MIT
    const license = join(root, 'scripts/third-party-licenses/garde-0.23.0-MIT.txt');
    notices.push(basename(license) + '\n' + readFileSync(license, 'utf8').trim());
  }
  if (!notices.length)
    throw new Error('Review license files for ' + crate.name + '@' + crate.version);
  reports.push(
    [crate.name + '@' + crate.version, crate.license, crate.repository, ...notices]
      .filter(Boolean)
      .join('\n\n'),
  );
}
writeFileSync(output, ['Rust backend dependencies', ...reports].join('\n\n==========\n\n') + '\n');
console.log('[package] collected upstream notices for ' + reports.length + ' Rust packages');
