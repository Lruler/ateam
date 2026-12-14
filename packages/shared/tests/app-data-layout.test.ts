import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computersRootDir,
  defaultAppRoot,
  resolveComputerSlotPaths,
  resolveConnectProfilePaths,
  safeComputerDirId,
  resolveStandaloneDaemonPaths,
  resolveBackendDataPaths,
  resolveComputerDataPaths,
  resolveDesktopAppPaths,
  resolveServerDataPaths,
  migrateLegacyAppRoot,
} from '../src/app-data-layout.js';

const R = '/tmp/approot';

describe('app data root selection', () => {
  it('uses ATEAM_DATA_DIR for every app root, ahead of the legacy variables', () => {
    expect(defaultAppRoot({ ATEAM_DATA_DIR: ' /new/root ' }, () => '/home/u')).toBe('/new/root');
    expect(
      defaultAppRoot({ ATEAM_DATA_DIR: '/new/root', DONE_DATA_DIR: '/old/root' }, () => '/home/u'),
    ).toBe('/new/root');
    expect(defaultAppRoot({ ATEAM_DATA_DIR: '   ', DONE_DATA_DIR: '/old/root' })).toBe('/old/root');
    expect(defaultAppRoot({ ATEAM_DATA_DIR: '   ', SILVERHAND_DIR: '/older/root' })).toBe(
      '/older/root',
    );
  });

  it('accepts the older directory overrides', () => {
    expect(defaultAppRoot({ DONE_DATA_DIR: ' /x/y ' }, () => '/home/u')).toBe('/x/y');
    expect(defaultAppRoot({ SILVERHAND_DIR: ' /x/z ' }, () => '/home/u')).toBe('/x/z');
  });

  it('uses .ateam for a fresh profile and opens a pre-rename profile in place', () => {
    const home = mkdtempSync(join(tmpdir(), 'ateam-data-root-'));
    try {
      const current = join(home, '.ateam');
      const legacy = join(home, '.done');
      expect(defaultAppRoot({}, () => home)).toBe(current);
      mkdirSync(legacy);
      expect(defaultAppRoot({ ATEAM_DATA_DIR: '  ', DONE_DATA_DIR: '' }, () => home)).toBe(legacy);
      mkdirSync(current);
      expect(defaultAppRoot({}, () => home)).toBe(current);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('resolves the standalone daemon state inside the selected root', () => {
    const legacy = resolveStandaloneDaemonPaths('/home/u/.ateam');
    expect(legacy.stateDir).toBe('/home/u/.ateam/daemon');
    expect(legacy.identity).toBe('/home/u/.ateam/daemon/identity.json');
    expect(legacy.runtimePids).toBe('/home/u/.ateam/daemon/runtime-pids');
  });

  it('computersRootDir — the per-computer profiles root', () => {
    expect(computersRootDir('/home/u/.ateam')).toBe('/home/u/.ateam/computers');
  });
});

describe('resolveDesktopAppPaths — current desktop layout', () => {
  const p = resolveDesktopAppPaths(R);

  it('desktop facet', () => {
    expect(p.desktop.root).toBe(`${R}/desktop`);
    expect(p.desktop.electronUserData).toBe(`${R}/desktop/electron-user-data`);
    expect(p.desktop.serverProfile).toBe(`${R}/desktop/server-profile.bin`);
    expect(p.desktop.session).toBe(`${R}/desktop/session.bin`);
  });

  it('app-scoped run/', () => {
    expect(p.run.root).toBe(`${R}/run`);
    expect(p.run.socket).toBe(`${R}/run/daemon.sock`);
    expect(p.run.outboundSocket).toBe(`${R}/run/daemon-outbound.sock`);
    expect(p.run.pidFile).toBe(`${R}/run/daemon.pid`);
    expect(p.run.identity).toBe(`${R}/run/identity.json`);
    expect(p.run.runtimePids).toBe(`${R}/run/runtime-pids`);
    expect(p.run.controlPlaneServerUrl).toBe(`${R}/run/control-plane-server-url`);
  });

  it('embedded server facet', () => {
    expect(p.embeddedServer.root).toBe(`${R}/embedded-server`);
    expect(p.embeddedServer.database).toBe(`${R}/embedded-server/ateam.db`);
    expect(p.embeddedServer.databaseWal).toBe(`${R}/embedded-server/ateam.db-wal`);
    expect(p.embeddedServer.databaseShm).toBe(`${R}/embedded-server/ateam.db-shm`);
    expect(p.embeddedServer.blobs).toBe(`${R}/embedded-server/blobs`);
    expect(p.embeddedServer.serverConfig).toBe(`${R}/embedded-server/config/server-config.json`);
    expect(p.embeddedServer.bootstrap).toBe(`${R}/embedded-server/embedded-bootstrap`);
  });

  it('shared roots', () => {
    expect(p.installationId).toBe(`${R}/installation_id`);
    expect(p.logs).toBe(`${R}/logs`);
    expect(p.attachmentsCache).toBe(`${R}/attachments-cache`);
  });

  it('there is no computers/local special case; slots key by computer id', () => {
    expect(p.computersRoot).toBe(`${R}/computers`);
    const slot = resolveComputerSlotPaths(R, 'Pj8F4THwMPAYyaPe');
    expect(slot.root).toBe(`${R}/computers/Pj8F4THwMPAYyaPe`);
    expect(slot.agents).toBe(`${R}/computers/Pj8F4THwMPAYyaPe/agents`);
    expect(slot.proxyConfig).toBe(`${R}/computers/Pj8F4THwMPAYyaPe/proxy-config.json`);
  });

  it('safeComputerDirId sanitizes hostile ids and never yields an empty segment', () => {
    // Same transform the connect profile key has always used: desktop and
    // connect slots are literally the same coordinates.
    expect(safeComputerDirId('a/b:c')).toBe('a_b_c');
    expect(safeComputerDirId('///')).toBe('_');
    expect(safeComputerDirId('')).toMatch(/^[0-9a-f]{12}$/);
  });

  it('the desktop-owned computer binding lives under desktop/', () => {
    expect(p.desktop.computerBinding).toBe(`${R}/desktop/computer-binding.json`);
  });
});

describe('resolveComputerDataPaths — explicit data roots (connect / custom)', () => {
  it('matches the historical connect layout (flat under the data root)', () => {
    const c = resolveComputerDataPaths('/data/root');
    expect(c.agents).toBe('/data/root/agents');
    expect(c.daemonConfig).toBe('/data/root/daemon-config.json');
    expect(c.proxyConfig).toBe('/data/root/proxy-config.json');
    expect(c.logs).toBe('/data/root/logs');
    expect(c.run.socket).toBe('/data/root/daemon.sock');
    expect(c.run.pidFile).toBe('/data/root/ateam-daemon.pid');
    expect(c.run.runtimePids).toBe('/data/root/runtime-pids');
  });
});

describe('resolveConnectProfilePaths — default connect profiles (#task:1608)', () => {
  it('slot holds ONLY durable state; transient and logs are app-scoped', () => {
    const p = resolveConnectProfilePaths(R, 'host/1');
    // Durable slot = the SAME coordinates as any computer slot.
    expect(p.slot).toEqual(resolveComputerSlotPaths(R, 'host/1'));
    expect(p.slot.root).toBe(`${R}/computers/host_1`);
    // Transient run family under the app-scoped run/ root, per profile.
    expect(p.run.root).toBe(`${R}/run/connect-host_1`);
    expect(p.run.socket).toBe(`${R}/run/connect-host_1/daemon.sock`);
    expect(p.run.pidFile).toBe(`${R}/run/connect-host_1/ateam-daemon.pid`);
    expect(p.run.runtimePids).toBe(`${R}/run/connect-host_1/runtime-pids`);
    // Logs under the single support-bundle root.
    expect(p.logs).toBe(`${R}/logs/connect-host_1`);
  });
});

describe('resolveServerDataPaths / resolveBackendDataPaths', () => {
  it('server facet matches the historical standalone layout', () => {
    const s = resolveServerDataPaths('/var/lib/ateam');
    expect(s.database).toBe('/var/lib/ateam/ateam.db');
    expect(s.blobs).toBe('/var/lib/ateam/blobs');
    expect(s.serverConfig).toBe('/var/lib/ateam/server-config.json');
    expect(s.bootstrap).toBe('/var/lib/ateam/embedded-bootstrap');
    expect(s.logs).toBe('/var/lib/ateam/logs');
  });

  it('the startBackend bundle matches the retired ateamDir derivations (no workspaces root — #task:1608 rev 3)', () => {
    expect(resolveBackendDataPaths('/d')).toEqual({
      blobsRootDir: '/d/blobs',
      embeddedBootstrapPath: '/d/embedded-bootstrap',
    });
  });
});

describe('legacy data root migration', () => {
  it('leaves a current root, a missing root, and a non-default root alone', () => {
    const home = mkdtempSync(join(tmpdir(), 'ateam-migrate-'));
    try {
      const current = join(home, '.ateam');
      mkdirSync(current);
      expect(migrateLegacyAppRoot(current, () => home)).toBeNull();

      const legacy = join(home, '.done');
      expect(migrateLegacyAppRoot(legacy, () => home)).toBeNull();

      const custom = join(home, 'custom-root');
      mkdirSync(custom);
      expect(migrateLegacyAppRoot(custom, () => home)).toBeNull();
      expect(existsSync(custom)).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('moves a legacy root and renames the embedded database with its wal and shm', () => {
    const home = mkdtempSync(join(tmpdir(), 'ateam-migrate-'));
    try {
      const legacy = join(home, '.done');
      const embedded = join(legacy, 'embedded-server');
      mkdirSync(embedded, { recursive: true });
      for (const suffix of ['', '-wal', '-shm']) {
        writeFileSync(join(embedded, `silverhand.db${suffix}`), 'x');
      }
      mkdirSync(join(legacy, 'desktop'));

      expect(migrateLegacyAppRoot(legacy, () => home)).toBe(join(home, '.ateam'));
      expect(existsSync(legacy)).toBe(false);
      for (const suffix of ['', '-wal', '-shm']) {
        expect(existsSync(join(home, '.ateam', 'embedded-server', `ateam.db${suffix}`))).toBe(true);
        expect(existsSync(join(home, '.ateam', 'embedded-server', `silverhand.db${suffix}`))).toBe(
          false,
        );
      }
      expect(existsSync(join(home, '.ateam', 'desktop'))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('moves the oldest legacy root too', () => {
    const home = mkdtempSync(join(tmpdir(), 'ateam-migrate-'));
    try {
      const legacy = join(home, '.maestro');
      mkdirSync(legacy);
      expect(migrateLegacyAppRoot(legacy, () => home)).toBe(join(home, '.ateam'));
      expect(existsSync(join(home, '.ateam'))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
