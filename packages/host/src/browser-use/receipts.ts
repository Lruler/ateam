import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserAct, BrowserResult, BrowserTask } from '@ateam/shared';

const ttl = 24 * 60 * 60 * 1000;
// Only an opaque id and the outcome survive a crash. No URL, profile,
// action arguments, page contents or target handles are persisted.
export class BrowserReceipts {
  private lastPrune = 0;
  constructor(private readonly directory: string) {}
  private path(scope: string, cmd: BrowserAct) {
    const key = createHash('sha256')
      .update(JSON.stringify([scope, cmd.taskId, cmd.operationId]))
      .digest('hex');
    return join(this.directory, key);
  }
  async reserve(scope: string, cmd: BrowserAct, backend: BrowserTask['backend']) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (Date.now() - this.lastPrune > 3600000) {
      this.lastPrune = Date.now();
      void this.prune().catch(() => {});
    }
    const path = this.path(scope, cmd);
    await writeFile(path, backend, { mode: 0o600, flag: 'wx', flush: true });
    return async () => writeFile(path, backend + ' confirmed', { mode: 0o600, flush: true });
  }
  async recover(scope: string, cmd: BrowserAct): Promise<BrowserResult | undefined> {
    const path = this.path(scope, cmd);
    const meta = await stat(path).catch(() => undefined);
    if (!meta || Date.now() - meta.mtimeMs > ttl) return;
    const [backend, status] = (await readFile(path, 'utf8')).split(' ');
    if (backend !== 'chrome' && backend !== 'embedded') return;
    return {
      taskId: cmd.taskId,
      backend,
      reason: 'unknown',
      origin: '',
      intent: 'interact',
      borrowed: false,
      busy: false,
      pageVersion: cmd.pageVersion,
      controlEpoch: cmd.controlEpoch,
      owner: 'user',
      duplicate: true,
      status: status === 'confirmed' ? 'finished' : 'unknown',
      effect: status === 'confirmed' ? 'confirmed' : 'unknown',
    };
  }
  private async prune() {
    for (const name of await readdir(this.directory)) {
      if (!/^[0-9a-f]{64}$/.test(name)) continue;
      const path = join(this.directory, name);
      if (Date.now() - (await stat(path)).mtimeMs > ttl) await unlink(path);
    }
  }
}
