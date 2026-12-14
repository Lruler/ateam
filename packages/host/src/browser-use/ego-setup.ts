import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveDesktopAppPaths } from '@ateam/shared/app-data-layout';
import { z } from 'zod';

const APP_NAME = 'ego lite.app';
const HELPER = 'Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser';
const DOWNLOADS = {
  arm64: 'https://cdn.ego.app/setup/macos/arm64/egolite-fHoqgZ74bOEM.dmg',
  x64: 'https://cdn.ego.app/setup/macos/x64/egolite-fHoqgZ74bOEM.dmg',
} as const;
const CLI_TIMEOUT = 30_000;
// The official importer may wait for the user's macOS Keychain confirmation.
const IMPORT_TIMEOUT = 10 * 60_000;
const busySetups = new Set<string>();
const pendingImports = new Map<string, string>();

const profileIdSchema = z
  .string()
  .min(1)
  .max(160)
  .refine((id) => !id.startsWith('-') && id !== '.' && id !== '..' && !/[/\\\p{Cc}]/u.test(id));
const selectionSchema = z.object({
  profileId: profileIdSchema.nullable(),
  lastEgoProfileId: profileIdSchema.optional(),
});
type EgoSelection = z.infer<typeof selectionSchema>;
const setupActionSchema = z.object({ type: z.enum(['status', 'enable', 'use-chrome']) }).strict();
const installationIdSchema = z.string().uuid();
class InvalidEgoSelection extends Error {}

export interface EgoBrowserSetupResult {
  supported: boolean;
  installed: boolean;
  enabled: boolean;
  defaultBrowser: 'ego' | 'chrome';
  selectionInvalid?: boolean;
}

interface Installation {
  app: string;
  cli: string;
}

let verification: { key: string; promise: Promise<void> } | undefined;

function egoDirectory(dataRoot: string) {
  return join(dataRoot, 'browser-use', 'ego');
}

function legacySelectionPath(dataRoot: string) {
  return join(egoDirectory(dataRoot), 'selection.json');
}

async function preferencePath(dataRoot: string): Promise<string> {
  const instancePath = await realpath(dataRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return resolve(dataRoot);
  });
  const instanceKey = createHash('sha256').update(instancePath).digest('hex');
  // The browser profile is authorized on this Mac. Keep its selection separate
  // from Studio data while keeping other Desktop instances on their own choices.
  return join(
    homedir(),
    'Library',
    'Application Support',
    'Ateam',
    'browser-use',
    'ego',
    `${instanceKey}.json`,
  );
}

export function supportsEgoBrowser() {
  return process.platform === 'darwin' && (process.arch === 'arm64' || process.arch === 'x64');
}

type LocalBrowserPreference = { browser: 'ego'; profileId: string | null } | { browser: 'chrome' };

export async function readLocalBrowserPreference(
  dataRoot: string,
): Promise<LocalBrowserPreference> {
  if (!supportsEgoBrowser() || !isAbsolute(dataRoot)) return { browser: 'chrome' };
  const selection = await resolveSelection(dataRoot, await preferencePath(dataRoot));
  return selection?.profileId === null
    ? { browser: 'chrome' }
    : { browser: 'ego', profileId: selection?.profileId ?? null };
}

async function resolveSelection(dataRoot: string, destination: string) {
  let selection = await readSelection(destination);
  if (!selection) {
    const previousRoot = await previousDefaultDesktopRoot(dataRoot);
    // The old Desktop's host-level selection took precedence over its
    // in-root file, which may have been copied unchanged during the upgrade.
    const legacy =
      (previousRoot ? await readSelection(await preferencePath(previousRoot)) : undefined) ??
      (await readSelection(legacySelectionPath(dataRoot))) ??
      (previousRoot ? await readSelection(legacySelectionPath(previousRoot)) : undefined);
    if (legacy) {
      await writeSelection(destination, legacy, 'migrate');
      selection = await readSelection(destination);
    }
  }
  return selection;
}

async function previousDefaultDesktopRoot(dataRoot: string): Promise<string | undefined> {
  if (resolve(dataRoot) !== join(homedir(), '.ateam')) return;
  const previousRoot = join(homedir(), '.done');
  const readInstallationId = async (root: string) => {
    const id = await readFile(resolveDesktopAppPaths(root).installationId, 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      },
    );
    const parsed = installationIdSchema.safeParse(id.trim());
    return parsed.success ? parsed.data : undefined;
  };
  const currentId = await readInstallationId(dataRoot);
  // A copied default Desktop installation keeps its ID. A new Desktop or
  // another Studio has no authority to inherit this Chrome-backed profile.
  if (currentId && currentId === (await readInstallationId(previousRoot))) return previousRoot;
}

async function readSelection(path: string): Promise<EgoSelection | undefined> {
  try {
    return selectionSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      throw new InvalidEgoSelection(
        'The saved Ego Lite profile selection is invalid. Enable Ego Lite again in Browser Use settings.',
      );
    }
    throw error;
  }
}

async function writeSelection(
  destination: string,
  selection: EgoSelection,
  mode: 'replace' | 'migrate' = 'replace',
) {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const staged = `${destination}.${randomUUID()}`;
  try {
    await writeFile(staged, JSON.stringify(selection), { mode: 0o600, flag: 'wx' });
    if (mode === 'migrate') {
      // A settings change may complete while an Agent is migrating the old file.
      await link(staged, destination).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
    } else {
      await rename(staged, destination);
    }
  } finally {
    await rm(staged, { force: true });
  }
}

async function findInstallation(dataRoot: string): Promise<Installation | undefined> {
  if (!supportsEgoBrowser() || !isAbsolute(dataRoot)) return;
  for (const candidate of [
    join('/Applications', APP_NAME),
    join(homedir(), 'Applications', APP_NAME),
    join(egoDirectory(dataRoot), APP_NAME),
  ]) {
    try {
      const app = await realpath(candidate);
      const cli = await realpath(join(app, HELPER));
      if (!cli.startsWith(`${app}${sep}`)) continue;
      await access(cli, constants.X_OK);
      return { app, cli };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(code ?? '')) throw error;
    }
  }
}

interface CommandResult {
  stdout: string;
  stderr: string;
  ok: boolean;
  timedOut: boolean;
}

function command(file: string, args: string[], timeout = CLI_TIMEOUT): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({
          stdout,
          stderr,
          ok: !error,
          timedOut: Boolean(error?.killed),
        }),
    );
  });
}

async function verifyApp(app: string) {
  const signed = await command('/usr/bin/codesign', ['--verify', '--deep', app]);
  const details = await command('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
  const identity = [details.stdout, details.stderr].join('\n');
  if (
    !signed.ok ||
    !details.ok ||
    !/^Identifier=com\.citrolabs\.ego\.lite$/m.test(identity) ||
    !/^TeamIdentifier=JGQLC6YQYJ$/m.test(identity)
  ) {
    throw new Error('Ego Lite does not have a valid Citro Labs signature.');
  }
  if (!(await command('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])).ok) {
    throw new Error('macOS could not verify the Ego Lite app.');
  }
}

async function verifyInstallation({ app, cli }: Installation): Promise<void> {
  // Current resolves to a versioned real path. The metadata also detects in-place
  // updates, replaced executables, and changes to the bundle's resource seal.
  const fingerprints = await Promise.all(
    [
      app,
      cli,
      join(app, 'Contents', 'MacOS', 'ego lite'),
      join(app, 'Contents', '_CodeSignature', 'CodeResources'),
    ].map(async (path) => {
      try {
        const file = await stat(path);
        return [path, file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [path];
        throw error;
      }
    }),
  );
  const key = JSON.stringify(fingerprints);
  if (verification?.key === key) return verification.promise;
  const next = { key, promise: verifyApp(app) };
  verification = next;
  try {
    await next.promise;
  } catch (error) {
    if (verification === next) verification = undefined;
    throw error;
  }
}

export async function findEgoBrowserCli(dataRoot: string): Promise<string | undefined> {
  // The helper is always resolved inside a known app bundle, never through an Agent's PATH.
  const installation = await findInstallation(dataRoot);
  if (!installation) return;
  await verifyInstallation(installation);
  return installation.cli;
}

async function installEgoApp(dataRoot: string): Promise<Installation> {
  const architecture = process.arch;
  if (architecture !== 'arm64' && architecture !== 'x64') {
    throw new Error('Ego Lite is not available for this Mac architecture.');
  }
  const root = egoDirectory(dataRoot);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(root, 'install-'));
  const image = join(temporary, 'ego.dmg');
  const mount = join(temporary, 'volume');
  const staged = join(temporary, APP_NAME);
  let mounted = false;
  try {
    const download = await command(
      '/usr/bin/curl',
      [
        '--fail',
        '--silent',
        '--show-error',
        '--location',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--connect-timeout',
        '15',
        '--max-time',
        '180',
        '--max-filesize',
        '500000000',
        '--output',
        image,
        DOWNLOADS[architecture],
      ],
      185_000,
    );
    if (!download.ok) throw new Error('Could not download Ego Lite from the official source.');
    await mkdir(mount, { mode: 0o700 });
    const attachment = await command(
      '/usr/bin/hdiutil',
      ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, image],
      60_000,
    );
    if (!attachment.ok) throw new Error('Could not mount the Ego Lite disk image.');
    mounted = true;
    if (!(await command('/usr/bin/ditto', [join(mount, APP_NAME), staged], 90_000)).ok) {
      throw new Error('Could not copy Ego Lite into the Ateam data directory.');
    }
    await verifyApp(staged);
    await rename(staged, join(root, APP_NAME)).catch((error: NodeJS.ErrnoException) => {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code ?? '')) throw error;
    });
    const installed = await findInstallation(dataRoot);
    if (!installed) throw new Error('The official Ego Lite browser helper was not found.');
    return installed;
  } finally {
    // Never traverse a mount that macOS could not detach.
    if (!mounted || (await command('/usr/bin/hdiutil', ['detach', mount])).ok) {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}

async function whilePreparing<T>(destination: string, run: () => Promise<T>): Promise<T> {
  if (busySetups.has(destination)) throw new Error('Ego Lite setup is already in progress.');
  busySetups.add(destination);
  try {
    return await run();
  } finally {
    busySetups.delete(destination);
  }
}

function parseCliOutput(result: CommandResult): unknown {
  // Ego Lite writes some JSON replies and nodejs console output to stderr.
  for (const output of [result.stdout, result.stderr]) {
    try {
      return JSON.parse(output.trim()) as unknown;
    } catch {
      for (const line of output.trim().split(/\r?\n/).reverse()) {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          // Other lines can be CLI diagnostics.
        }
      }
    }
  }
  throw new Error('Ego Lite did not return a usable reply.');
}

async function egoCli(cli: string, args: string[], timeout = CLI_TIMEOUT): Promise<unknown> {
  const result = await command(cli, args, timeout);
  if (result.timedOut)
    throw new Error('Ego Lite timed out. Check for a macOS confirmation prompt.');
  if (!result.ok)
    throw new Error('Ego Lite could not complete the action. Check the browser and try again.');
  return parseCliOutput(result);
}

const egoProfilesSchema = z.object({
  profiles: z.array(z.object({ id: profileIdSchema, isDefault: z.boolean().optional() })),
});
const chromeProfilesSchema = z.object({
  success: z.literal(true),
  browser_sources: z.array(
    z.object({
      browser_source: z.string(),
      profiles: z.array(
        z.object({ dir_name: profileIdSchema, is_default: z.boolean().optional() }),
      ),
    }),
  ),
});
const importResultSchema = z.object({
  success: z.literal(true),
  new_profile_dirs: z.array(profileIdSchema),
});

async function getEgoProfiles(cli: string, timeout: number) {
  const raw = await egoCli(
    cli,
    ['nodejs', '-e', 'console.log(JSON.stringify(await listProfiles()));'],
    timeout,
  );
  const result = egoProfilesSchema.safeParse(raw);
  if (!result.success) throw new Error('Could not read the available Ego Lite profiles.');
  return result.data.profiles;
}

async function launchEgo(installation: Installation) {
  const launch = await command('/usr/bin/open', [
    '-g',
    '-a',
    installation.app,
    '--args',
    '--skip-onboarding',
    '--no-startup-window',
  ]);
  if (!launch.ok) throw new Error('Could not start Ego Lite.');
  // Launch Services can return before the browser's CLI service accepts connections.
  const deadline = Date.now() + CLI_TIMEOUT;
  while (true) {
    try {
      return await getEgoProfiles(installation.cli, Math.max(1, deadline - Date.now()));
    } catch (error) {
      if (Date.now() + 250 >= deadline) throw error;
      await delay(250);
    }
  }
}

async function defaultChromeProfile(cli: string) {
  const raw = await egoCli(cli, ['import', 'list']);
  const result = chromeProfilesSchema.safeParse(raw);
  if (!result.success) throw new Error('Could not read the available Chrome profiles.');
  const profiles = result.data.browser_sources
    .filter((source) => source.browser_source === 'chrome')
    .flatMap((source) => source.profiles);
  if (!profiles.length) return;
  const profile =
    profiles.find((item) => item.is_default) ??
    profiles.find((item) => item.dir_name === 'Default') ??
    (profiles.length === 1 ? profiles[0] : undefined);
  if (!profile) throw new Error('Chrome did not identify a default profile for Ego Lite.');
  return profile.dir_name;
}

export async function runEgoBrowserSetup(
  dataRoot: string,
  rawAction: unknown,
): Promise<EgoBrowserSetupResult> {
  if (!isAbsolute(dataRoot)) throw new Error('The Ateam data directory must be an absolute path.');
  const parsed = setupActionSchema.safeParse(rawAction);
  if (!parsed.success) throw new Error('Invalid Ego Lite setup request.');
  const { type } = parsed.data;
  if (!supportsEgoBrowser()) {
    if (type === 'status') {
      return { supported: false, installed: false, enabled: false, defaultBrowser: 'chrome' };
    }
    throw new Error('Ateam supports preparing Ego Lite on macOS.');
  }
  const destination = await preferencePath(dataRoot);
  if (type === 'status') {
    const [installation, state] = await Promise.all([
      findInstallation(dataRoot),
      resolveSelection(dataRoot, destination).then(
        (selection) => ({ selection, invalid: false }),
        () => ({ selection: undefined, invalid: true }),
      ),
    ]);
    return {
      supported: true,
      installed: Boolean(installation),
      enabled: Boolean(state.selection?.profileId),
      defaultBrowser: state.selection?.profileId === null ? 'chrome' : 'ego',
      ...(state.invalid && { selectionInvalid: true }),
    };
  }
  return whilePreparing(destination, async () => {
    const [installed, saved] = await Promise.all([
      findInstallation(dataRoot).catch((error) => {
        if (type === 'use-chrome') return undefined;
        throw error;
      }),
      resolveSelection(dataRoot, destination).catch((error) => {
        if (type === 'use-chrome' || error instanceof InvalidEgoSelection) return undefined;
        throw error;
      }),
    ]);
    const remembered =
      pendingImports.get(destination) ?? saved?.profileId ?? saved?.lastEgoProfileId;
    if (type === 'use-chrome') {
      await writeSelection(destination, {
        profileId: null,
        ...(remembered && { lastEgoProfileId: remembered }),
      });
      pendingImports.delete(destination);
      return {
        supported: true,
        installed: Boolean(installed),
        enabled: false,
        defaultBrowser: 'chrome',
      };
    }

    const installation = installed ?? (await installEgoApp(dataRoot));
    await verifyInstallation(installation);
    const profiles = await launchEgo(installation);
    const profileId =
      remembered && profiles.some((profile) => profile.id === remembered)
        ? remembered
        : await importOrUseDefault(installation.cli, profiles);
    // A retry after a local write failure can bind the committed import without copying it again.
    pendingImports.set(destination, profileId);
    await writeSelection(destination, { profileId });
    pendingImports.delete(destination);
    return { supported: true, installed: true, enabled: true, defaultBrowser: 'ego' };
  });
}

async function importOrUseDefault(
  cli: string,
  egoProfiles: z.infer<typeof egoProfilesSchema>['profiles'],
): Promise<string> {
  const chromeProfile = await defaultChromeProfile(cli);
  if (chromeProfile) {
    const raw = await egoCli(
      cli,
      ['import', '--browser', 'chrome', '--profile', chromeProfile, '--no-default'],
      IMPORT_TIMEOUT,
    );
    const result = importResultSchema.safeParse(raw);
    if (!result.success || result.data.new_profile_dirs.length !== 1) {
      throw new Error('Ego Lite could not copy the default Chrome profile.');
    }
    return result.data.new_profile_dirs[0]!;
  }
  const profile =
    egoProfiles.find((item) => item.isDefault) ??
    (egoProfiles.length === 1 ? egoProfiles[0] : undefined);
  if (!profile) throw new Error('Ego Lite did not provide a default profile.');
  return profile.id;
}
