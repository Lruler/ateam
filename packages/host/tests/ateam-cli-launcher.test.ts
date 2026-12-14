import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  chooseAteamCliLauncher,
  resolveLocalAteamCliLauncher,
} from '../src/daemon/ateam-cli-launcher.js';

describe('daemon ateam CLI launcher', () => {
  it('prefers the daemon-local launcher over server-supplied launchers', () => {
    const local = {
      command: '/Electron',
      args: ['/Resources/ateam-cli/cli.mjs'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    };

    expect(
      chooseAteamCliLauncher({
        serverLauncher: { command: 'ateam', args: [] },
        localLauncher: local,
      }),
    ).toBe(local);

    expect(
      chooseAteamCliLauncher({
        serverLauncher: null,
        localLauncher: local,
      }),
    ).toBe(local);

    const explicit = { command: '/explicit-node', args: ['/explicit-cli.js'] };
    expect(
      chooseAteamCliLauncher({
        serverLauncher: explicit,
        localLauncher: local,
      }),
    ).toBe(local);
  });

  it('uses the server launcher when no daemon-local launcher exists', () => {
    const explicit = { command: '/explicit-node', args: ['/explicit-cli.js'] };
    expect(
      chooseAteamCliLauncher({
        serverLauncher: explicit,
        localLauncher: null,
      }),
    ).toBe(explicit);
  });

  it('fails loudly when neither server nor daemon can supply a launcher', () => {
    expect(() =>
      chooseAteamCliLauncher({
        serverLauncher: null,
        localLauncher: null,
      }),
    ).toThrow(/no ateam CLI launcher/);
  });

  it('resolves the release app sibling CLI bundle', () => {
    const root = mkdtempSync(join(tmpdir(), 'ateam-cli-release-'));
    try {
      const daemonDir = join(root, 'Resources', 'ateam-daemon');
      const cliDir = join(root, 'Resources', 'ateam-cli');
      mkdirSync(daemonDir, { recursive: true });
      mkdirSync(cliDir, { recursive: true });
      const daemonEntry = join(daemonDir, 'daemon.mjs');
      const cliEntry = join(cliDir, 'cli.mjs');
      writeFileSync(daemonEntry, '');
      writeFileSync(cliEntry, '');

      expect(
        resolveLocalAteamCliLauncher({
          entryUrl: pathToFileURL(daemonEntry).href,
          execPath: '/Electron',
        }),
      ).toEqual({
        command: '/Electron',
        args: [cliEntry],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves the npm package sibling CLI bundle', () => {
    const root = mkdtempSync(join(tmpdir(), 'ateam-cli-npm-'));
    try {
      const distDir = join(root, 'node_modules', '@ateam-ai', 'daemon', 'dist');
      mkdirSync(distDir, { recursive: true });
      const daemonEntry = join(distDir, 'daemon.js');
      const cliEntry = join(distDir, 'cli.js');
      writeFileSync(daemonEntry, '');
      writeFileSync(cliEntry, '');

      expect(
        resolveLocalAteamCliLauncher({
          entryUrl: pathToFileURL(daemonEntry).href,
          execPath: '/node',
        }),
      ).toEqual({
        command: '/node',
        args: [cliEntry],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not resolve the repo dev bundle sibling CLI', () => {
    const root = mkdtempSync(join(tmpdir(), 'ateam-cli-dev-'));
    try {
      const daemonDir = join(root, 'packages', 'host', 'dist');
      const cliDir = join(root, 'packages', 'cli', 'dist');
      mkdirSync(daemonDir, { recursive: true });
      mkdirSync(cliDir, { recursive: true });
      const daemonEntry = join(daemonDir, 'daemon.js');
      const cliEntry = join(cliDir, 'cli.js');
      writeFileSync(daemonEntry, '');
      writeFileSync(cliEntry, '');

      expect(
        resolveLocalAteamCliLauncher({
          entryUrl: pathToFileURL(daemonEntry).href,
          execPath: '/node',
        }),
      ).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
