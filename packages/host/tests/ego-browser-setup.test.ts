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
const homeFixture = vi.hoisted(() => ({ path: '' }));
vi.mock('node:child_process', () => ({ execFile }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => homeFixture.path,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { homedir } = await import('node:os');
  return {
    ...actual,
    realpath: async (file: string) => {
      if (file.startsWith('/Applications/') || file.startsWith(`${homedir()}/Applications/`)) {
        throw Object.assign(new Error('App not present in test fixture'), { code: 'ENOENT' });
      }
      return actual.realpath(file);
    },
  };
});

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
let root: string;
let cli: string;

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  homeFixture.path = await mkdtemp(join(tmpdir(), 'ateam-ego-setup-test-'));
  root = join(homeFixture.path, 'studio');
  await mkdir(root);
  cli = join(
    root,
    'browser-use/ego/ego lite.app/Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser',
  );
  execFile.mockReset();
});

afterEach(async () => {
  Object.defineProperty(process, 'platform', platform);
  await rm(homeFixture.path, { recursive: true, force: true });
});

async function installed() {
  await mkdir(dirname(cli), { recursive: true });
  await writeFile(cli, '', { mode: 0o700 });
  execFile.mockImplementation((file: string, args: string[], _options, callback) => {
    if (file === '/usr/bin/codesign' && args.includes('-dv')) {
      callback(null, '', 'Identifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n');
    } else if (file.endsWith('/ego-browser') && args[0] === 'nodejs') {
      callback(
        null,
        '',
        JSON.stringify({
          profiles: [
            { id: 'Default', name: 'Ego default' },
            { id: 'Profile 1', name: 'Imported work' },
          ],
        }),
      );
    } else if (file.endsWith('/ego-browser') && args[1] === 'list') {
      callback(
        null,
        '',
        JSON.stringify({
          success: true,
          browser_sources: [
            {
              browser_source: 'chrome',
              profiles: [
                { dir_name: 'Default', display_name: 'Work', email: 'not-returned@example.test' },
              ],
            },
            {
              browser_source: 'edge',
              profiles: [{ dir_name: 'Profile 5', display_name: 'Edge work' }],
            },
          ],
        }),
      );
    } else if (file.endsWith('/ego-browser') && args[0] === 'import') {
      callback(null, '', JSON.stringify({ success: true, new_profile_dirs: ['Profile 1'] }));
    } else {
      callback(null, '', '');
    }
  });
}

async function savedSelection(contents: string) {
  const file = join(root, 'browser-use/ego/selection.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents);
}

describe('Ego Browser Use setup', () => {
  it('keeps the authorized profile when this instance is reset and isolates other instances', async () => {
    await installed();
    await runEgoBrowserSetup(root, { type: 'select', profileId: 'Profile 1' });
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

  it('adopts a valid legacy selection and keeps a later switch to Chrome across a reset', async () => {
    await savedSelection('{"profileId":"Profile 1"}');
    const authorized = { browser: 'ego', profileId: 'Profile 1' };
    await expect(
      Promise.all([readLocalBrowserPreference(root), readLocalBrowserPreference(root)]),
    ).resolves.toEqual([authorized, authorized]);
    await rm(root, { recursive: true });
    await mkdir(root);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual(authorized);

    await runEgoBrowserSetup(root, { type: 'select', profileId: null });
    await savedSelection('{"profileId":"Profile 1"}');
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
    await rm(root, { recursive: true });
    await mkdir(root);
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
  });

  it('checks status without launching or installing the browser', async () => {
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toEqual({
      supported: true,
      installed: false,
      enabled: false,
      defaultBrowser: 'ego',
      profileId: null,
    });
    await installed();
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toMatchObject({
      installed: true,
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it.each(['{broken', '{"profileId":7}'])(
    'stops routing on a corrupt selection and allows reverting to Chrome',
    async (selection) => {
      await savedSelection(selection);
      await expect(readLocalBrowserPreference(root)).rejects.toThrow('selection is invalid');
      await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toMatchObject({
        installed: false,
        selectionInvalid: true,
      });
      await expect(runEgoBrowserSetup(root, { type: 'select', profileId: null })).resolves.toEqual({
        supported: true,
        installed: false,
        enabled: false,
        defaultBrowser: 'chrome',
        profileId: null,
      });
      await expect(readLocalBrowserPreference(root)).resolves.toEqual({ browser: 'chrome' });
      expect(execFile).not.toHaveBeenCalled();
    },
  );

  it('keeps the chosen backend when the Ego Lite app is removed', async () => {
    await savedSelection('{"profileId":"Profile 1"}');
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toMatchObject({
      installed: false,
      enabled: true,
      profileId: 'Profile 1',
    });
  });

  it('replaces a corrupt selection with a verified Ego profile', async () => {
    await savedSelection('{broken');
    await installed();
    const status = await runEgoBrowserSetup(root, { type: 'select', profileId: 'Profile 1' });
    expect(status.selectionInvalid).toBeUndefined();
    expect(status).toMatchObject({ installed: true, enabled: true, profileId: 'Profile 1' });
    await expect(readLocalBrowserPreference(root)).resolves.toEqual({
      browser: 'ego',
      profileId: 'Profile 1',
    });
  });

  it('imports the selected Chrome profile through the official CLI and keeps the default unchanged', async () => {
    await installed();
    await runEgoBrowserSetup(root, { type: 'select', profileId: 'Default' });
    const result = await runEgoBrowserSetup(root, { type: 'import', profileId: 'Default' });
    expect(result).toMatchObject({
      enabled: true,
      profileId: 'Default',
      importedProfileId: 'Profile 1',
      chromeProfiles: [{ id: 'Default', name: 'Work' }],
      profiles: [
        { id: 'Default', name: 'Ego default' },
        { id: 'Profile 1', name: 'Imported work' },
      ],
    });
    expect(await readLocalBrowserPreference(root)).toEqual({
      browser: 'ego',
      profileId: 'Default',
    });
    const calls = execFile.mock.calls.filter(
      ([file, args]) => file.endsWith('/ego-browser') && args[1] === '--browser',
    );
    expect(calls.map(([, args]) => args)).toEqual([
      ['import', '--browser', 'chrome', '--profile', 'Default', '--no-default'],
    ]);
    expect(JSON.stringify(result)).not.toContain('not-returned@example.test');
    await runEgoBrowserSetup(root, { type: 'select', profileId: null });
    expect(await readLocalBrowserPreference(root)).toEqual({ browser: 'chrome' });
  });

  it('keeps the successful import receipt when refreshing the profile list fails', async () => {
    await installed();
    const run = execFile.getMockImplementation()!;
    execFile.mockImplementation((file: string, args: string[], options, callback) => {
      if (file.endsWith('/ego-browser') && args[0] === 'nodejs') {
        callback(new Error('Profile list unavailable'), '', '');
        return;
      }
      run(file, args, options, callback);
    });
    const result = await runEgoBrowserSetup(root, { type: 'import', profileId: 'Default' });
    expect(result).toMatchObject({
      importedProfileId: 'Profile 1',
      message: expect.stringContaining('imported'),
    });
    expect(result.profiles).toBeUndefined();
    expect(
      execFile.mock.calls.filter(
        ([file, args]) => file.endsWith('/ego-browser') && args[1] === '--browser',
      ),
    ).toHaveLength(1);
  });

  it('rejects unlisted profiles and refuses to use a helper from an unsigned app', async () => {
    await installed();
    await expect(
      runEgoBrowserSetup(root, { type: 'select', profileId: 'Unknown' }),
    ).rejects.toThrow('profile is unavailable');
    await expect(
      runEgoBrowserSetup(root, { type: 'import', profileId: '--clear-existing-profiles' }),
    ).rejects.toThrow('Invalid');
    expect(await readLocalBrowserPreference(root)).toEqual({ browser: 'ego', profileId: null });
    execFile.mockImplementation((_file, _args, _options, callback) => callback(null, '', ''));
    await writeFile(cli, 'changed helper');
    await expect(findEgoBrowserCli(root)).rejects.toThrow('Citro Labs signature');
  });

  it('shares successful verification until the signed installation changes', async () => {
    await installed();
    await expect(Promise.all([findEgoBrowserCli(root), findEgoBrowserCli(root)])).resolves.toEqual([
      expect.stringContaining('/Helpers/ego-browser'),
      expect.stringContaining('/Helpers/ego-browser'),
    ]);
    await findEgoBrowserCli(root);
    const verifications = () =>
      execFile.mock.calls.filter(
        ([file, args]) => file === '/usr/bin/codesign' && args.includes('--verify'),
      );
    expect(verifications()).toHaveLength(1);
    await writeFile(cli, 'new helper');
    await findEgoBrowserCli(root);
    expect(verifications()).toHaveLength(2);
  });

  it('installs the verified official app only when setup is requested', async () => {
    execFile.mockImplementation((file: string, args: string[], _options, callback) => {
      if (file === '/usr/bin/ditto') {
        const destination = args[1];
        if (!destination) return callback(new Error('Missing staged app path'), '', '');
        const stagedHelper = join(
          destination,
          'Contents/Frameworks/ego Framework.framework/Versions/Current/Helpers/ego-browser',
        );
        void mkdir(dirname(stagedHelper), { recursive: true })
          .then(() => writeFile(stagedHelper, '', { mode: 0o700 }))
          .then(
            () => callback(null, '', ''),
            (error) => callback(error, '', ''),
          );
      } else if (file === '/usr/bin/codesign' && args.includes('-dv')) {
        callback(null, '', 'Identifier=com.citrolabs.ego.lite\nTeamIdentifier=JGQLC6YQYJ\n');
      } else {
        callback(null, '', '');
      }
    });
    await expect(runEgoBrowserSetup(root, { type: 'prepare' })).resolves.toMatchObject({
      installed: true,
      enabled: false,
    });
    const invocations = execFile.mock.calls.map(([file]) => file);
    expect(invocations[0]).toBe('/usr/bin/curl');
    expect(execFile.mock.calls[0]?.[1]?.at(-1)).toMatch(
      /^https:\/\/cdn\.ego\.app\/setup\/macos\/(arm64|x64)\//,
    );
    expect(invocations).toContain('/usr/sbin/spctl');
    expect(invocations.indexOf('/usr/sbin/spctl')).toBeLessThan(
      invocations.indexOf('/usr/bin/open'),
    );
    await expect(runEgoBrowserSetup(root, { type: 'status' })).resolves.toMatchObject({
      installed: true,
    });
    expect(execFile.mock.calls.filter(([file]) => file === '/usr/bin/curl')).toHaveLength(1);
  });
});
