import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findEgoBrowserCli,
  readLocalBrowserPreference,
  runEgoBrowserSetup,
} from '../src/browser-use/ego-setup.js';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
const homeFixture = vi.hoisted(() => ({
  path: '',
  failSelectionRead: false,
  failSelectionWrite: false,
}));
vi.mock('node:child_process', () => ({ execFile }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => homeFixture.path,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: async (file: string) => {
      if (
        file.startsWith('/Applications/') ||
        file.startsWith(`${homeFixture.path}/Applications/`)
      ) {
        throw Object.assign(new Error('App not present in test fixture'), { code: 'ENOENT' });
      }
      return actual.realpath(file);
    },
    readFile: async (file: string, encoding: BufferEncoding) => {
      if (homeFixture.failSelectionRead && file.endsWith('.json')) {
        throw Object.assign(new Error('Could not read browser settings'), { code: 'EACCES' });
      }
      return actual.readFile(file, encoding);
    },
    rename: async (source: string, destination: string) => {
      if (homeFixture.failSelectionWrite && destination.endsWith('.json')) {
        throw new Error('Could not save browser settings');
      }
      return actual.rename(source, destination);
    },
  };
});

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
let root: string;
let cli: string;
let egoProfiles: { id: string; isDefault?: boolean }[];
const chromeProfiles = [
  { dir_name: 'Default', is_default: false },
  { dir_name: 'Profile 2', is_default: true },
];
const enabled = { supported: true, installed: true, enabled: true, defaultBrowser: 'ego' };
const importArgs = ['import', '--browser', 'chrome', '--profile', 'Profile 2', '--no-default'];

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  homeFixture.path = await mkdtemp(join(tmpdir(), 'ateam-ego-setup-test-'));
  homeFixture.failSelectionRead = false;
  homeFixture.failSelectionWrite = false;
  root = join(homeFixture.path, 'studio');
  await mkdir(root);
  cli = join(
    root,
    'browser-use/ego/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser',
  );
  egoProfiles = [{ id: 'Default', isDefault: true }];
  execFile.mockReset();
});

afterEach(async () => {
  Object.defineProperty(process, 'platform', platform);
  await rm(homeFixture.path, { recursive: true, force: true });
});

function mockEgoCli(
  options: { noChrome?: boolean; failImport?: boolean; startDelay?: boolean } = {},
) {
  let serviceStarting = options.startDelay;
  execFile.mockImplementation((file: string, args: string[], _options, callback) => {
    if (file === '/usr/bin/codesign' && args.includes('-dv')) {
      callback(null, '', 'Identifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n');
    } else if (file.endsWith('/ego-browser') && args[0] === 'nodejs') {
      if (serviceStarting) {
        serviceStarting = false;
        callback(new Error('service is starting'), '', '');
        return;
      }
      callback(null, '', JSON.stringify({ profiles: egoProfiles }));
    } else if (file.endsWith('/ego-browser') && args[0] === 'import' && args[1] === 'list') {
      const sources = [{ browser_source: 'edge', profiles: [{ dir_name: 'Default' }] }];
      if (!options.noChrome) sources.push({ browser_source: 'chrome', profiles: chromeProfiles });
      callback(null, '', JSON.stringify({ success: true, browser_sources: sources }));
    } else if (file.endsWith('/ego-browser') && args[0] === 'import') {
      if (options.failImport) {
        callback(null, '', JSON.stringify({ success: false, new_profile_dirs: [] }));
        return;
      }
      egoProfiles.push({ id: 'Profile 1' });
      callback(null, '', JSON.stringify({ success: true, new_profile_dirs: ['Profile 1'] }));
    } else if (file === '/usr/bin/ditto') {
      const destination = args[1];
      const helperPath = cli.split('.app/')[1];
      if (!destination || !helperPath) {
        callback(new Error('Missing staged Ego Lite helper'), '', '');
        return;
      }
      const stagedHelper = join(destination, helperPath);
      void mkdir(dirname(stagedHelper), { recursive: true })
        .then(() => writeFile(stagedHelper, '', { mode: 0o700 }))
        .then(
          () => callback(null, '', ''),
          (error) => callback(error, '', ''),
        );
    } else {
      callback(null, '', '');
    }
  });
}

async function installed(options?: Parameters<typeof mockEgoCli>[0]) {
  await mkdir(dirname(cli), { recursive: true });
  await writeFile(cli, '', { mode: 0o700 });
  mockEgoCli(options);
}

async function savedSelection(contents: string, dataRoot = root) {
  const file = join(dataRoot, 'browser-use/ego/selection.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents);
}

const callsTo = (file: string) => execFile.mock.calls.filter(([name]) => name === file);
const importCommands = () =>
  execFile.mock.calls.filter(
    ([file, args]) => file.endsWith('/ego-browser') && args[1] === '--browser',
  );

describe('Ego Browser Use setup', () => {
  it('carries a saved profile over only for the same upgraded Desktop installation', async () => {
    const oldRoot = join(homeFixture.path, '.done');
    const newRoot = join(homeFixture.path, '.ateam');
    await mkdir(oldRoot);
    await mkdir(newRoot);
    const previousId = 'd20871ba-8951-4a27-a5bc-be822f6e7288';
    const newId = 'ecacf39d-0e2a-4483-8cd5-b4ce7b4609ef';
    await writeFile(join(oldRoot, 'installation_id'), previousId);
    await writeFile(join(newRoot, 'installation_id'), newId);
    await savedSelection('{"profileId":"Profile 1"}', oldRoot);
    const approved = { browser: 'ego', profileId: 'Profile 1' };
    // The actual upgrade kept the old authorization outside the old data root.
    await expect(readLocalBrowserPreference(oldRoot)).resolves.toEqual(approved);
    await rm(join(oldRoot, 'browser-use/ego/selection.json'));
    await expect(readLocalBrowserPreference(newRoot)).resolves.toEqual({
      browser: 'ego',
      profileId: null,
    });
    await writeFile(join(newRoot, 'installation_id'), previousId);
    await expect(readLocalBrowserPreference(newRoot)).resolves.toEqual(approved);
    expect(execFile).not.toHaveBeenCalled();

    await runEgoBrowserSetup(newRoot, { type: 'use-chrome' });
    await expect(readLocalBrowserPreference(newRoot)).resolves.toEqual({ browser: 'chrome' });
    await expect(readLocalBrowserPreference(oldRoot)).resolves.toEqual(approved);
  });

  it('preserves the previous Desktop’s explicit choice of Chrome when it is upgraded', async () => {
    const oldRoot = join(homeFixture.path, '.done');
    const newRoot = join(homeFixture.path, '.ateam');
    await mkdir(oldRoot);
    await mkdir(newRoot);
    const id = 'd20871ba-8951-4a27-a5bc-be822f6e7288';
    await writeFile(join(oldRoot, 'installation_id'), id);
    await writeFile(join(newRoot, 'installation_id'), id);
    await savedSelection('{"profileId":"Profile 3"}', oldRoot);
    await runEgoBrowserSetup(oldRoot, { type: 'use-chrome' });
    await savedSelection('{"profileId":"Profile 3"}', newRoot);
    await expect(readLocalBrowserPreference(newRoot)).resolves.toEqual({ browser: 'chrome' });
  });

  it('keeps an approved profile through a Studio reset and isolates other instances', async () => {
    await installed();
    await runEgoBrowserSetup(root, { type: 'enable' });
    await rm(root, { recursive: true });
    await mkdir(root);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({
      browser: 'ego',
      profileId: 'Profile 1',
    });
    const other = join(homeFixture.path, 'another-instance');
    await mkdir(other);
    await expect(readLocalBrowserPreference(other)).resolves.toEqual({
      browser: 'ego',
      profileId: null,
    });
  });

  it('migrates the previous settings and safely switches to Chrome across a reset', async () => {
    await savedSelection('{"profileId":"Profile 1"}');
    const authorized = { browser: 'ego', profileId: 'Profile 1' };
    await expect(
      Promise.all([readLocalBrowserPreference(root), readLocalBrowserPreference(root)]),
    ).resolves.toEqual([authorized, authorized]);
    await rm(root, { recursive: true });
    await mkdir(root);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual(authorized);

    await runEgoBrowserSetup(root, { type: 'use-chrome' });
    await savedSelection('{"profileId":"Profile 1"}');
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
    await rm(root, { recursive: true });
    await mkdir(root);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
  });

  it('checks status without starting a browser or copying data', async () => {
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toEqual({
      supported: true,
      installed: false,
      enabled: false,
      defaultBrowser: 'ego',
    });
    await installed();
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toMatchObject({
      installed: true,
      enabled: false,
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each(['{broken', '{"profileId":7}'])(
    'allows a corrupt configuration to switch to Chrome without launching Ego',
    async (selection) => {
      await savedSelection(selection);
      await expect(readLocalBrowserPreference(root)).rejects.toThrow('selection is invalid');
      await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toMatchObject({
        installed: false,
        selectionInvalid: true,
      });
      await expect(runEgoBrowserSetup(root, { type: 'use-chrome' })).resolves.toEqual({
        supported: true,
        installed: false,
        enabled: false,
        defaultBrowser: 'chrome',
      });
      expect(execFile).not.toHaveBeenCalled();
    },
  );

  it('uses the official default Chrome profile and activates the returned Ego profile', async () => {
    await installed({ startDelay: true });
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).resolves.toEqual(enabled);
    expect(callsTo('/usr/bin/open')).toHaveLength(1);
    expect(callsTo('/usr/bin/open')[0]?.[1]).toEqual([
      '-g',
      '-a',
      expect.stringMatching(/ego lite\.app$/),
      '--args',
      '--skip-onboarding',
      '--no-startup-window',
    ]);
    expect(importCommands().map(([, args]) => args)).toEqual([importArgs]);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({
      browser: 'ego',
      profileId: 'Profile 1',
    });
  });

  it('retains the existing selected profile and reuses it after switching from Chrome', async () => {
    await installed();
    await savedSelection('{"profileId":"Profile 1"}');
    egoProfiles.push({ id: 'Profile 1' });
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).resolves.toEqual(enabled);
    await runEgoBrowserSetup(root, { type: 'use-chrome' });
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
    await runEgoBrowserSetup(root, { type: 'enable' });
    expect(importCommands()).toHaveLength(0);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({
      browser: 'ego',
      profileId: 'Profile 1',
    });
  });

  it('uses Ego Lite’s own default when Chrome has no local profiles', async () => {
    await installed({ noChrome: true });
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).resolves.toEqual(enabled);
    expect(importCommands()).toHaveLength(0);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({
      browser: 'ego',
      profileId: 'Default',
    });
  });

  it('keeps Chrome active when the importer fails', async () => {
    await installed({ failImport: true });
    await runEgoBrowserSetup(root, { type: 'use-chrome' });
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).rejects.toThrow(
      'could not copy the default Chrome profile',
    );
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
  });

  it('keeps an unreadable authorization from triggering a new copy', async () => {
    await installed();
    homeFixture.failSelectionRead = true;
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).rejects.toThrow(
      'Could not read browser settings',
    );
    expect(callsTo('/usr/bin/open')).toHaveLength(0);
    expect(importCommands()).toHaveLength(0);
    await expect(runEgoBrowserSetup(root, { type: 'use-chrome' })).resolves.toMatchObject({
      defaultBrowser: 'chrome',
    });
  });

  it('retries a failed settings write without copying Chrome again', async () => {
    await installed();
    homeFixture.failSelectionWrite = true;
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).rejects.toThrow(
      'Could not save browser settings',
    );
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({
      browser: 'ego',
      profileId: null,
    });
    homeFixture.failSelectionWrite = false;
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).resolves.toEqual(enabled);
    expect(importCommands()).toHaveLength(1);
  });

  it('serializes enable and browser preference writes during a migration', async () => {
    await installed();
    let markImportStarted!: () => void;
    let finishImport!: () => void;
    const importStarted = new Promise<void>((resolve) => {
      markImportStarted = resolve;
    });
    const run = execFile.getMockImplementation()!;
    execFile.mockImplementation((file, args, options, callback) => {
      if (file.endsWith('/ego-browser') && args[1] === '--browser') {
        finishImport = () => run(file, args, options, callback);
        markImportStarted();
      } else {
        run(file, args, options, callback);
      }
    });
    const enable = runEgoBrowserSetup(root, { type: 'enable' });
    await importStarted;
    try {
      await expect(runEgoBrowserSetup(root, { type: 'use-chrome' })).rejects.toThrow(
        'already in progress',
      );
    } finally {
      finishImport();
    }
    await expect(enable).resolves.toEqual(enabled);
  });

  it('ignores private client-supplied profile settings and verifies the vendor app', async () => {
    await installed();
    await expect(
      runEgoBrowserSetup(root, { type: 'enable', profileId: '--clear-existing-profiles' }),
    ).rejects.toThrow('Invalid');
    execFile.mockImplementation((_file, _args, _options, callback) => callback(null, '', ''));
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).rejects.toThrow(
      'Citro Labs signature',
    );
    expect(callsTo('/usr/bin/open')).toHaveLength(0);
    expect(importCommands()).toHaveLength(0);
  });

  it('shares successful verification until the signed installation changes', async () => {
    await installed();
    await expect(Promise.all([findEgoBrowserCli(root), findEgoBrowserCli(root)])).resolves.toEqual([
      expect.stringContaining('/Helpers/ego-browser'),
      expect.stringContaining('/Helpers/ego-browser'),
    ]);
    await findEgoBrowserCli(root);
    const verifications = () =>
      callsTo('/usr/bin/codesign').filter(([, args]) => args.includes('--verify'));
    expect(verifications()).toHaveLength(1);
    await writeFile(cli, 'new helper');
    await expect(findEgoBrowserCli(root)).resolves.toBe(cli.replace(/^\/var\//, '/private/var/'));
    expect(verifications()).toHaveLength(2);
  });

  it('installs and activates the signed official app with the same enable action', async () => {
    mockEgoCli();
    await expect(runEgoBrowserSetup(root, { type: 'enable' })).resolves.toEqual(enabled);
    expect(callsTo('/usr/bin/curl')[0]?.[1].at(-1)).toMatch(
      /^https:\/\/cdn\.ego\.app\/setup\/macos\/(arm64|x64)\//,
    );
    const invocations = execFile.mock.calls.map(([file]) => file);
    expect(invocations.indexOf('/usr/sbin/spctl')).toBeLessThan(
      invocations.indexOf('/usr/bin/open'),
    );
    expect(importCommands()).toHaveLength(1);
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toEqual(enabled);
    expect(callsTo('/usr/bin/curl')).toHaveLength(1);
  });
});
