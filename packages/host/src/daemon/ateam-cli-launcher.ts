import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AteamCliLauncher } from './spawn-prep.js';

export type { AteamCliLauncher } from './spawn-prep.js';

export function chooseAteamCliLauncher(args: {
  serverLauncher: AteamCliLauncher | null;
  localLauncher: AteamCliLauncher | null;
}): AteamCliLauncher {
  if (args.localLauncher) return args.localLauncher;
  if (args.serverLauncher) return args.serverLauncher;
  throw new Error(
    'runtime_start: no ateam CLI launcher supplied by server and no daemon-local launcher was resolved',
  );
}

export function resolveLocalAteamCliLauncher(
  input: {
    entryUrl?: string;
    execPath?: string;
  } = {},
): AteamCliLauncher | null {
  const entryUrl = input.entryUrl ?? import.meta.url;
  const hostExecPath = input.execPath ?? process.execPath;
  const entryDir = dirname(fileURLToPath(entryUrl));
  const candidates: Array<{ entry: string; env?: Record<string, string> }> = [
    // NPM package layout:
    //   node_modules/@ateam-ai/daemon/dist/daemon.js
    //   node_modules/@ateam-ai/daemon/dist/cli.js
    // Desktop dev also uses this layout with Electron as its Node host.
    // Pin Node mode in the shim even when a runtime shell scrubs its env.
    { entry: resolve(entryDir, 'cli.js'), env: { ELECTRON_RUN_AS_NODE: '1' } },
    // Release layout:
    //   Resources/ateam-daemon/daemon.mjs
    //   Resources/ateam-cli/cli.mjs
    {
      entry: resolve(entryDir, '..', 'ateam-cli', 'cli.mjs'),
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
  ];

  const candidate = candidates.find((item) => existsSync(item.entry));
  if (!candidate) return null;

  return {
    command: hostExecPath,
    args: [candidate.entry],
    ...(candidate.env ? { env: candidate.env } : {}),
  };
}
