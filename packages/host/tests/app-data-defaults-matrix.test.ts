import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { defaultAppRoot } from '@silverhand/shared/app-data-layout';
import { defaultDaemonIdentityPath } from '../src/daemon/identity.js';
import { defaultRuntimePidRootDir } from '../src/daemon/runtime-pidfiles.js';
import { defaultSilverhandStateRoot } from '../src/daemon/computer-profile.js';
import { deriveLocalOutboundFrameSocketPath } from '../src/daemon/local-outbound-frame-server.js';

describe('host default paths follow DONE_DATA_DIR', () => {
  const ENV_ROOT = '/tmp/explicit-done-data';
  afterEach(() => vi.unstubAllEnvs());

  const expectedFor = (root: string) => ({
    identity: join(root, 'daemon', 'identity.json'),
    runtimePids: join(root, 'daemon', 'runtime-pids'),
    stateRoot: root,
    outboundSocket: join(root, 'run', 'daemon-outbound.sock'),
  });

  const readAll = () => ({
    identity: defaultDaemonIdentityPath(),
    runtimePids: defaultRuntimePidRootDir(),
    stateRoot: defaultSilverhandStateRoot(),
    outboundSocket: deriveLocalOutboundFrameSocketPath(),
  });

  it('identity / runtime-pids / state root / outbound socket all move with an explicit env root', () => {
    vi.stubEnv('DONE_DATA_DIR', ENV_ROOT);
    expect(readAll()).toEqual(expectedFor(ENV_ROOT));
  });

  it('unset, empty, and whitespace env all fall back to the home root (blank after trim = unset)', () => {
    vi.stubEnv('SILVERHAND_DIR', undefined);
    for (const variant of [undefined, '', '   '] as const) {
      vi.stubEnv('DONE_DATA_DIR', variant);
      expect(readAll(), `env=${JSON.stringify(variant)}`).toEqual(expectedFor(defaultAppRoot({})));
    }
  });

  it('a padded value is trimmed to the root (one contract for every entry point)', () => {
    vi.stubEnv('DONE_DATA_DIR', `  ${ENV_ROOT}  `);
    expect(readAll()).toEqual(expectedFor(ENV_ROOT));
  });
});
