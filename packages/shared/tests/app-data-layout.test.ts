import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computersRootDir,
  defaultAppRoot,
  macAppDataRoots,
  resolveComputerSlotPaths,
  resolveConnectProfilePaths,
  safeComputerDirId,
  resolveStandaloneDaemonPaths,
  resolveBackendDataPaths,
  resolveComputerDataPaths,
  resolveDesktopAppPaths,
  resolveServerDataPaths,
} from '../src/app-data-layout.js';

const R = '/tmp/approot';

describe('app data root selection', () => {
  it('keeps both macOS storage locations protected with a custom data root', () => {
    expect(macAppDataRoots('/home/u')).toEqual([
      '/home/u/.ateam',
      '/home/u/Library/Application Support/Ateam',
    ]);
  });

  it('uses ATEAM_DATA_DIR for every app root', () => {
    expect(defaultAppRoot({ ATEAM_DATA_DIR: ' /new/root ' }, () => '/home/u')).toBe('/new/root');
    expect(defaultAppRoot({ ATEAM_DATA_DIR: '   ' }, () => '/home/u')).toBe('/home/u/.ateam');
  });

  it('uses .ateam for a fresh profile', () => {
    const home = mkdtempSync(join(tmpdir(), 'ateam-data-root-'));
    try {
      expect(defaultAppRoot({}, () => home)).toBe(join(home, '.ateam'));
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
