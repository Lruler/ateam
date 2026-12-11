import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

// pnpm's physical module IDs can contain two node_modules segments. The last
// one identifies the package that owns the bundled file, including scoped names.
export function bundleNotices(inputs, repoRoot) {
  const roots = new Set();
  for (const id of inputs) {
    const path = id.replace(/^\0/, '').split('?')[0];
    if (!path.includes('node_modules') || !existsSync(path)) continue;
    const real = realpathSync(path);
    const marker = sep + 'node_modules' + sep;
    const start = real.lastIndexOf(marker);
    if (start < 0) continue;
    const parts = real.slice(start + marker.length).split(sep);
    const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1);
    roots.add(resolve(real.slice(0, start + marker.length), ...name));
  }
  const records = new Map();
  for (const root of roots) {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const identity = pkg.name + '@' + pkg.version;
    if (records.has(identity)) continue;
    const files = readdirSync(root, { withFileTypes: true })
      .filter(
        (f) =>
          f.isFile() &&
          /^(?:(?:[a-z0-9]+[-_.])?(?:licen[cs]e|unlicense)|copying|notice|copyright)(?:$|[-_.])/i.test(
            f.name,
          ),
      )
      .map((f) => f.name)
      .sort();
    const notices = files.map((f) => f + '\n' + readFileSync(join(root, f), 'utf8').trim());
    // These releases omit the license file from the published npm tarball.
    // Radix declares its shared repository in each affected package's manifest.
    if (!notices.length) {
      const fallback =
        pkg.repository?.url === 'git+https://github.com/radix-ui/primitives.git'
          ? 'radix-primitives'
          : {
              'react-remove-scroll-bar@2.3.8': 'react-remove-scroll-bar',
              'lazy-val@1.0.5': 'lazy-val-1.0.5',
              'https-proxy-agent@5.0.1': 'node-proxy-agent-2013',
              'agent-base@6.0.2': 'node-proxy-agent-2013',
            }[identity];
      if (!fallback || pkg.license !== 'MIT')
        throw new Error('Missing bundled license for ' + identity);
      notices.push(
        readFileSync(
          join(repoRoot, 'scripts/third-party-licenses', fallback + '.txt'),
          'utf8',
        ).trim(),
      );
    }
    records.set(identity, [identity, ...notices].join('\n\n'));
  }
  return (
    [
      'Third-party notices',
      ...Array.from(records.keys())
        .sort()
        .map((k) => records.get(k)),
    ].join('\n\n==========\n\n') + '\n'
  );
}
