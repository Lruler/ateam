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

const profileIdSchema = z
  .string()
  .min(1)
  .max(160)
  .refine((id) => !id.startsWith('-') && id !== '.' && id !== '..' && !/[/\\\p{Cc}]/u.test(id));
const selectionSchema = z.object({ profileId: profileIdSchema.nullable() });
type EgoSelection = z.infer<typeof selectionSchema>;
const setupActionSchema = z.union([
  z.object({ type: z.enum(['status', 'prepare', 'profiles', 'chrome-profiles']) }),
  z.object({ type: z.literal('import'), profileId: profileIdSchema }),
  z.object({ type: z.literal('select'), profileId: profileIdSchema.nullable() }),
]);

interface BrowserProfile {
  id: string;
  name: string;
}

export interface EgoBrowserSetupResult {
  supported: boolean;
  installed: boolean;
  enabled: boolean;
  defaultBrowser: 'ego' | 'chrome';
  profileId: string | null;
  selectionInvalid?: boolean;
  profiles?: BrowserProfile[];
  chromeProfiles?: BrowserProfile[];
  importedProfileId?: string;
  message?: string;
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
  const destination = await preferencePath(dataRoot);
  let selection = await readSelection(destination);
  if (!selection) {
    const legacy = await readSelection(legacySelectionPath(dataRoot));
    if (legacy) {
      await writeSelection(destination, legacy, 'migrate');
      selection = await readSelection(destination);
    }
  }
  return selection?.profileId === null
    ? { browser: 'chrome' }
    : { browser: 'ego', profileId: selection?.profileId ?? null };
}

async function readSelection(path: string): Promise<EgoSelection | undefined> {
  try {
    return selectionSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      throw new Error(
        'The saved Ego Lite profile selection is invalid. Choose a profile again or switch to Chrome.',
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

async function whilePreparing<T>(dataRoot: string, run: () => Promise<T>): Promise<T> {
  if (busySetups.has(dataRoot)) throw new Error('Ego Lite setup is already in progress.');
  busySetups.add(dataRoot);
  try {
    return await run();
  } finally {
    busySetups.delete(dataRoot);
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
  throw new Error(
    'Ego Lite did not return a usable reply. Open the app and finish first-run setup.',
  );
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
  profiles: z.array(z.object({ id: profileIdSchema, name: z.string() })),
});
const chromeProfilesSchema = z.object({
  success: z.literal(true),
  browser_sources: z.array(
    z.object({
      browser_source: z.string(),
      profiles: z.array(z.object({ dir_name: profileIdSchema, display_name: z.string() })),
    }),
  ),
});
const importResultSchema = z.object({
  success: z.literal(true),
  new_profile_dirs: z.array(profileIdSchema),
});

async function getEgoProfiles(cli: string): Promise<BrowserProfile[]> {
  const raw = await egoCli(cli, [
    'nodejs',
    '-e',
    'console.log(JSON.stringify(await listProfiles()));',
  ]);
  const result = egoProfilesSchema.safeParse(raw);
  if (!result.success) throw new Error('Could not read the available Ego Lite profiles.');
  return result.data.profiles;
}

async function getChromeProfiles(cli: string): Promise<BrowserProfile[]> {
  const raw = await egoCli(cli, ['import', 'list']);
  const result = chromeProfilesSchema.safeParse(raw);
  if (!result.success) throw new Error('Could not read the available Chrome profiles.');
  return result.data.browser_sources
    .filter((source) => source.browser_source === 'chrome')
    .flatMap(({ profiles }) =>
      profiles.map(({ dir_name, display_name }) => ({
        id: dir_name,
        name: display_name,
      })),
    );
}

export async function runEgoBrowserSetup(
  dataRoot: string,
  rawAction: unknown,
): Promise<EgoBrowserSetupResult> {
  if (!isAbsolute(dataRoot)) throw new Error('The Ateam data directory must be an absolute path.');
  const parsed = setupActionSchema.safeParse(rawAction);
  if (!parsed.success) throw new Error('Invalid Ego Lite setup request.');
  const action = parsed.data;
  const canPrepare = supportsEgoBrowser();
  if (!canPrepare && action.type !== 'status') {
    throw new Error('Ateam supports preparing Ego Lite on macOS.');
  }
  if (action.type === 'select' && action.profileId === null) {
    // Recovery must work even when the old selection cannot be parsed or the App was removed.
    await writeSelection(await preferencePath(dataRoot), { profileId: null });
  }
  const [installed, selection] = await Promise.all([
    findInstallation(dataRoot),
    readLocalBrowserPreference(dataRoot).then(
      (preference) => ({ preference, invalid: false }),
      () => ({ preference: null, invalid: true }),
    ),
  ]);
  const profileId = selection.preference?.browser === 'ego' ? selection.preference.profileId : null;
  const status: EgoBrowserSetupResult = {
    supported: canPrepare,
    installed: Boolean(installed),
    enabled: profileId !== null,
    defaultBrowser: selection.preference?.browser ?? 'ego',
    profileId,
    ...(selection.invalid ? { selectionInvalid: true } : {}),
  };
  if (action.type === 'status' || (action.type === 'select' && action.profileId === null))
    return status;
  if (action.type === 'prepare') {
    return whilePreparing(dataRoot, async () => {
      const installation = installed ?? (await installEgoApp(dataRoot));
      await verifyInstallation(installation);
      if (!(await command('/usr/bin/open', ['-a', installation.app])).ok) {
        throw new Error('Could not open Ego Lite.');
      }
      return { ...status, installed: true };
    });
  }
  if (!installed) throw new Error('Prepare Ego Lite before choosing or importing a profile.');
  await verifyInstallation(installed);
  if (action.type === 'profiles')
    return { ...status, profiles: await getEgoProfiles(installed.cli) };
  if (action.type === 'chrome-profiles')
    return { ...status, chromeProfiles: await getChromeProfiles(installed.cli) };
  if (action.type === 'select') {
    const profiles = await getEgoProfiles(installed.cli);
    if (!profiles.some(({ id }) => id === action.profileId))
      throw new Error('That Ego Lite profile is unavailable.');
    await writeSelection(await preferencePath(dataRoot), { profileId: action.profileId });
    return {
      supported: canPrepare,
      installed: true,
      enabled: true,
      defaultBrowser: 'ego',
      profileId: action.profileId,
      profiles,
    };
  }
  if (action.type !== 'import') return status;
  return whilePreparing(dataRoot, async () => {
    const chromeProfiles = await getChromeProfiles(installed.cli);
    if (!chromeProfiles.some(({ id }) => id === action.profileId)) {
      throw new Error('That Chrome profile is unavailable.');
    }
    const raw = await egoCli(
      installed.cli,
      ['import', '--browser', 'chrome', '--profile', action.profileId, '--no-default'],
      IMPORT_TIMEOUT,
    );
    const result = importResultSchema.safeParse(raw);
    if (!result.success || result.data.new_profile_dirs.length !== 1) {
      throw new Error('Ego Lite did not confirm that the selected Chrome profile was imported.');
    }
    const importedProfileId = result.data.new_profile_dirs[0];
    const imported = { ...status, chromeProfiles, importedProfileId };
    try {
      return { ...imported, profiles: await getEgoProfiles(installed.cli) };
    } catch {
      // The vendor has already written the new profile. Keep the successful receipt
      // so the caller refreshes the list instead of importing the same data again.
      return {
        ...imported,
        message: 'Chrome profile imported. Refresh the Ego Lite profiles to continue.',
      };
    }
  });
}
