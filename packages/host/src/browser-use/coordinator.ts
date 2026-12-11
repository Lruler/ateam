import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export interface BrowserState {
  sessions: Record<string, { target: string; touchedAt: number }>;
}
export const TAB_LEASE_MS = 15 * 60_000;

/** A lock covers restore-tab + browser operation + state write, across MCP/CLI processes. */
export async function withBrowserLock<T>(
  dir: string,
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, 'operation.lock');
  const id = `${process.pid}-${randomUUID()}`;
  // Publish a complete owner atomically; a crash cannot leave an ownerless lock.
  const candidate = join(dir, `pending-${id}`);
  await mkdir(candidate, { mode: 0o700 });
  await writeFile(join(candidate, 'owner'), JSON.stringify({ pid: process.pid, id }), {
    mode: 0o600,
  });
  const started = Date.now();
  try {
    while (true) {
      signal?.throwIfAborted();
      try {
        await rename(candidate, lock);
        break;
      } catch (err) {
        if (!['EEXIST', 'ENOTEMPTY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
        try {
          const owner = JSON.parse(await readFile(join(lock, 'owner'), 'utf8'));
          if (Number.isInteger(owner.pid) && owner.pid > 0) {
            try {
              process.kill(owner.pid, 0);
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code === 'ESRCH') {
                // Only one reaper can examine this directory. Re-read after acquiring
                // it: another waiter may already have replaced the old lock.
                const reaper = join(lock, 'reaper');
                await mkdir(reaper);
                const latest = JSON.parse(await readFile(join(lock, 'owner'), 'utf8'));
                if (latest.id === owner.id) {
                  const stale = `${lock}.stale-${id}`;
                  await rename(lock, stale);
                  await rm(stale, { recursive: true, force: true });
                  continue;
                }
                await rm(reaper, { recursive: true, force: true });
              }
            }
          }
        } catch {
          /* Another waiter may be reaping. Fail closed on corrupt or incomplete state. */
        }
        if (Date.now() - started > 130_000) {
          throw new Error(
            `Browser Use is busy or its lock is incomplete (${lock}). Retry; do not start a second browser daemon.`,
          );
        }
        await delay(100, undefined, { signal });
      }
    }
    try {
      signal?.throwIfAborted();
      return await run();
    } finally {
      const owner = JSON.parse(await readFile(join(lock, 'owner'), 'utf8'));
      if (owner.id === id) await rm(lock, { recursive: true, force: true });
    }
  } finally {
    await rm(candidate, { recursive: true, force: true });
  }
}

export async function readBrowserState(dir: string): Promise<BrowserState> {
  try {
    const state = JSON.parse(await readFile(join(dir, 'tabs.json'), 'utf8'));
    if (!state || typeof state.sessions !== 'object' || Array.isArray(state.sessions))
      throw new Error('Invalid browser session state');
    for (const entry of Object.values(state.sessions) as BrowserState['sessions'][string][]) {
      if (!entry || typeof entry.target !== 'string' || !Number.isFinite(entry.touchedAt))
        throw new Error('Invalid browser tab state');
    }
    return state;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { sessions: {} };
    throw err;
  }
}

export async function writeBrowserState(dir: string, state: BrowserState): Promise<void> {
  const temp = join(dir, `tabs-${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
  await rename(temp, join(dir, 'tabs.json'));
}

export function claimTab(
  state: BrowserState,
  scope: string,
  target: string,
  now = Date.now(),
): void {
  for (const [owner, entry] of Object.entries(state.sessions)) {
    if (owner !== scope && entry.target === target && now - entry.touchedAt < TAB_LEASE_MS) {
      throw new Error(
        'This tab is in use by another Ateam session. Use a different tab or ask that session to browser_release_tab. Idle leases expire after 15 minutes.',
      );
    }
  }
  state.sessions[scope] = { target, touchedAt: now };
}
