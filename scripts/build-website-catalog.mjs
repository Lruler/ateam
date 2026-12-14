import { readdir, readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';

const sharedCatalog = new URL(
  '../packages/app-ui/src/lib/agent-portrait-catalog.json',
  import.meta.url,
);
const artwork = new URL('../website/assets/portraits/', import.meta.url);
const output = new URL('catalog.json', artwork);
const creditsPath = new URL('credits.json', artwork);
// CLI labels from packages/shared/src/runtime-catalog.ts.
const runtimeNames = {
  antigravity: 'Antigravity CLI',
  claude: 'Claude Code',
  codex: 'Codex CLI',
  cursor: 'Cursor',
  gemini: 'Gemini',
  grok: 'Grok Build',
  opencode: 'OpenCode',
  pi: 'Pi',
  qoder: 'Qoder',
  trae: 'TRAE CLI',
};
const { names, runtimes } = JSON.parse(await readFile(sharedCatalog, 'utf8'));
const creditsText = await readFile(creditsPath, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '[]';
  throw error;
});
const credits = new Map(
  JSON.parse(creditsText).map(({ id, artist, source, license, licenseUrl, modifications }) => [
    id,
    { artist, source, license, licenseUrl, modifications },
  ]),
);
const files = await readdir(artwork, { withFileTypes: true });
const images = new Set(
  files
    .filter((file) => file.isFile() && file.name.endsWith('.webp'))
    .map((file) => file.name.slice(0, -5)),
);

for (const id of images) {
  if (!Object.hasOwn(names, id)) {
    throw new Error('Portrait has no entry in the shared catalog: ' + id);
  }
}
const rows = Object.entries(names).flatMap(([id, name]) => {
  if (!images.has(id)) return [];
  const matchingRuntimes = Object.entries(runtimes)
    .filter(([, portrait]) => portrait === id)
    .map(([runtime]) => runtimeNames[runtime] ?? runtime);
  const credit = credits.get(id);
  return [{ id, name, runtimes: matchingRuntimes, ...(credit ? { credit } : {}) }];
});
const contents = JSON.stringify(rows, null, 2) + '\n';

if (process.argv.includes('--check')) {
  if ((await readFile(output, 'utf8')) !== contents) {
    throw new Error(
      'Website portrait catalog is stale. Run node scripts/build-website-catalog.mjs.',
    );
  }
} else {
  await writeFile(output, contents, 'utf8');
}
console.log('Website portrait catalog: ' + rows.length + ' portraits');
