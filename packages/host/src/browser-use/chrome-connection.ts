import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

export const CHROME_HOST = 'internal.maestro.browser';
export const CHROME_EXTENSION_ORIGIN = 'chrome-extension://bnpjokjlnejgbcbboekickakdphippaa/';
export const CHROME_RECONNECT =
  'Ateam Chrome extension is disconnected. Click Ateam in the Chrome toolbar to reconnect. ' +
  'If the desktop app moved, run `maestro browser chrome-setup` and load the extension from the printed folder.';

export interface ChromeConnection {
  port: number;
  token: string;
}

export function chromeRelayDirectory(home = homedir()): string {
  const user = createHash('sha256').update(home).digest('hex').slice(0, 12);
  // Chrome's native host and the Agent can inherit different TMPDIR values.
  return join('/tmp', `maestro-chrome-${user}`);
}

export function chromeConnectionPath(home = homedir()): string {
  return join(chromeRelayDirectory(home), 'connection.json');
}

function chromeModePath(): string {
  return join(homedir(), '.maestro-chrome-connection');
}

export function chromeHarnessDirectory(token: string): string {
  return join(chromeRelayDirectory(), token.slice(0, 20));
}

export async function validateChromeRelayDirectory(): Promise<void> {
  const dir = await lstat(chromeRelayDirectory());
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) {
    throw new Error(
      'Ateam Chrome relay directory must be private and owned by the current user.',
    );
  }
}

export async function readChromeConnection(): Promise<ChromeConnection | undefined> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  try {
    await validateChromeRelayDirectory();
    const value = JSON.parse(await readFile(chromeConnectionPath(), 'utf8')) as ChromeConnection;
    if (
      !Number.isInteger(value.port) ||
      value.port < 1 ||
      value.port > 65535 ||
      typeof value.token !== 'string' ||
      !/^[0-9a-f]{64}$/.test(value.token)
    ) {
      throw new Error(CHROME_RECONNECT);
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

export function chromeNativeManifestPath(chromeProfile?: string): string {
  if (chromeProfile && !isAbsolute(chromeProfile)) {
    throw new Error('Use an absolute path for the Chrome user data directory.');
  }
  const defaultDir =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome')
      : process.platform === 'linux'
        ? join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'google-chrome')
        : undefined;
  if (!defaultDir) throw new Error('Ateam Chrome extension setup supports macOS and Linux.');
  return join(chromeProfile ?? defaultDir, 'NativeMessagingHosts', `${CHROME_HOST}.json`);
}

export async function resolveChromeConnection(): Promise<ChromeConnection | undefined> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  const connection = await readChromeConnection();
  if (connection && (await chromeRelayRequest(connection, 'health'))) return connection;
  const configured = await readFile(chromeModePath(), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    },
  );
  if (configured) throw new Error(CHROME_RECONNECT);
}

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export async function installChromeHost(entry: string, manifestPath: string): Promise<void> {
  const path = join(dirname(manifestPath), CHROME_HOST + '-host');
  await mkdir(dirname(manifestPath), { recursive: true, mode: 0o700 });
  const argv = [process.execPath, entry, 'browser', 'chrome-host'];
  await writeChromeFile(
    path,
    `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${argv.map(shellQuote).join(' ')} "$@"\n`,
    0o700,
  );
  await writeChromeFile(
    manifestPath,
    JSON.stringify({
      name: CHROME_HOST,
      description: 'Ateam Browser Use',
      type: 'stdio',
      path,
      allowed_origins: [CHROME_EXTENSION_ORIGIN],
    }),
    0o600,
  );
  await writeChromeFile(chromeModePath(), manifestPath + '\n', 0o600);
}

async function writeChromeFile(path: string, value: string, mode: number): Promise<void> {
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, value, { mode, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function removeChromeHost(manifestPath: string): Promise<void> {
  await unlinkIfExists(manifestPath);
  await unlinkIfExists(join(dirname(manifestPath), CHROME_HOST + '-host'));
  const configured = await readFile(chromeModePath(), 'utf8').catch(() => '');
  if (configured === manifestPath + '\n') await unlinkIfExists(chromeModePath());
}

export async function chromeRelayRequest(
  connection: ChromeConnection,
  path: 'health' | 'release',
  targetId?: string,
): Promise<boolean> {
  return fetch(`http://127.0.0.1:${connection.port}/${connection.token}/${path}`, {
    method: 'POST',
    body: targetId,
    redirect: 'error',
    signal: AbortSignal.timeout(path === 'health' ? 500 : 5000),
  }).then(
    (response) => response.ok,
    () => false,
  );
}
