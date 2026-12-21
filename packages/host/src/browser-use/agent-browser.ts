import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import type { BrowserAct, BrowserCommand } from '@ateam/shared';
import type { Driver, Page, PageEvent } from './page.js';

const commands = new Set([
  'Page.getFrameTree',
  'Page.enable',
  'Page.getLayoutMetrics',
  'Page.createIsolatedWorld',
  'Page.getNavigationHistory',
  'Page.setLifecycleEventsEnabled',
  'Accessibility.enable',
  'Accessibility.disable',
  'Accessibility.getFullAXTree',
  'Accessibility.getPartialAXTree',
  'DOM.enable',
  'DOM.getDocument',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.scrollIntoViewIfNeeded',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.getNodeForLocation',
  'DOM.focus',
  'DOM.getFrameOwner',
  'DOM.requestNode',
  'Runtime.enable',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.releaseObjectGroup',
  'Runtime.releaseObject',
  'Runtime.getProperties',
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
]);
const events = new Set([
  'Page.frameNavigated',
  'Page.navigatedWithinDocument',
  'Page.domContentEventFired',
  'Page.loadEventFired',
  'Runtime.executionContextCreated',
  'Runtime.executionContextDestroyed',
  'Runtime.executionContextsCleared',
  'DOM.documentUpdated',
]);

// This socket presents one synthetic browser containing exactly one already-bound page.
// Browser-wide methods, target creation, storage, network and screencasts never pass through.
export class ScopedDriver implements Driver {
  private readonly sessionId = randomUUID();
  private readonly path = '/' + randomUUID();
  private server?: WebSocketServer;
  private client?: WebSocket;
  private home?: string;
  private closed = false;
  private baseline?: string;
  constructor(
    private readonly binary: string,
    private readonly page: Page,
    private readonly allowed: () => boolean,
  ) {}
  readonly event: PageEvent = (method, params) => {
    if (events.has(method) && this.client?.readyState === WebSocket.OPEN) {
      this.client.send(JSON.stringify({ method, params, sessionId: this.sessionId }));
    }
  };
  private async forward({
    method,
    params = {},
    sessionId,
  }: {
    method: string;
    params?: Record<string, unknown>;
    sessionId?: string;
  }) {
    const targetId = this.page.targetId;
    if (
      this.closed ||
      !this.allowed() ||
      (params.targetId !== undefined && params.targetId !== targetId)
    )
      throw Error();
    const targetInfo = {
      targetId,
      type: 'page',
      title: '',
      url: this.page.href,
      attached: false,
      canAccessOpener: false,
    };
    switch (method) {
      case 'Browser.getVersion':
        return {
          product: 'Chrome/' + (process.versions.chrome ?? '144.0'),
          protocolVersion: '1.3',
          revision: '',
          userAgent: 'Chrome',
          jsVersion: process.versions.v8,
        };
      case 'Target.getTargets':
        return { targetInfos: [targetInfo] };
      case 'Target.getTargetInfo':
        return { targetInfo };
      case 'Target.attachToTarget':
        if (params.targetId !== targetId) throw Error();
        return { sessionId: this.sessionId };
      case 'Target.setDiscoverTargets':
      case 'Target.detachFromTarget':
      case 'Target.setAutoAttach':
        return {};
    }
    if (sessionId !== this.sessionId) throw Error();
    if (method === 'Network.enable') return {};
    if (!commands.has(method)) throw Error();
    return this.page.call(method, params);
  }
  private async start() {
    if (this.closed) throw Error('closed');
    if (this.home) {
      if (this.client?.readyState !== WebSocket.OPEN) throw Error('driver_disconnected');
      return;
    }
    const home = await mkdtemp(join('/tmp', 'at-ab-'));
    if (this.closed) {
      await rm(home, { recursive: true, force: true });
      throw Error('closed');
    }
    this.home = home;
    const server = (this.server = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      path: this.path,
      maxPayload: 1024 * 1024,
      verifyClient: (info: { origin: string }) => !info.origin && !this.client && !this.closed,
    }));
    server.on('connection', (socket) => {
      this.client = socket;
      socket.on('error', () => socket.terminate());
      socket.on('message', async (data) => {
        let request;
        try {
          request = JSON.parse(data.toString());
        } catch {
          socket.terminate();
          return;
        }
        const response = await this.forward(request).then(
          (result) => ({ result: result ?? {} }),
          () => ({ error: { code: -32000, message: 'Page operation unavailable' } }),
        );
        if (socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify({ id: request.id, ...response }));
      });
    });
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('driver_unavailable');
    await this.run(['connect', 'ws://127.0.0.1:' + addr.port + this.path]);
    await this.run(['stream', 'disable']);
  }
  private run(args: string[], stdin?: string): Promise<any> {
    const home = this.home!;
    if (this.closed && args[0] !== 'close') return Promise.reject(Error('closed'));
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.binary,
        ['--session', 'task', '--json', ...args],
        {
          cwd: home,
          env: {
            HOME: home,
            PATH: '/usr/bin:/bin',
            TMPDIR: home,
            NO_PROXY: '127.0.0.1,localhost',
            AGENT_BROWSER_IDLE_TIMEOUT_MS: '960000',
            AGENT_BROWSER_DEFAULT_TIMEOUT: '5000',
            AGENT_BROWSER_NO_AUTO_DIALOG: '1',
          },
          timeout: 8000,
          maxBuffer: 4 * 1024 * 1024,
          encoding: 'utf8',
        },
        (error, stdout) => {
          try {
            if (error) throw error;
            const response = JSON.parse(stdout);
            if (Array.isArray(response) && response.length && response.every((row) => row.success))
              return resolve(response.map((row) => row.result));
            if (response.success) return resolve(response.data);
          } catch {
            /* Do not pass child stderr, arguments or page data into failure logs. */
          }
          reject(Error('driver_' + args[0] + '_failed'));
        },
      );
      child.stdin?.on('error', () => {}).end(stdin);
    });
  }
  async snapshot(options: Partial<Extract<BrowserCommand, { op: 'snapshot' }>>) {
    await this.start();
    const args = ['snapshot', '-c'];
    if (options.interactive) args.push('-i');
    if (options.selector) args.push('-s', options.selector);
    const key = JSON.stringify(args);
    const result = await this.run([
      ...args,
      '--delta',
      ...(options.delta && key === this.baseline ? [] : ['--full']),
    ]);
    const snap = result.snapshot;
    const text =
      typeof snap === 'string' ? snap : snap.kind === 'full' ? snap.tree : JSON.stringify(snap);
    this.baseline = text.length <= 32000 ? key : undefined;
    return text.slice(0, 32000);
  }
  async read(regions: string[]) {
    await this.start();
    const rows = await this.run(
      ['batch', '--bail', '--omit-command'],
      JSON.stringify(regions.map((s) => ['get', 'text', s])),
    );
    if (rows.length !== regions.length) throw Error('incomplete_read');
    return rows.map((row: { text: string }) => row.text.slice(0, 3000));
  }
  async act(action: BrowserAct) {
    await this.start();
    const ref = '@' + action.ref?.replace(/^@/, '');
    const cmd =
      action.action === 'fill'
        ? ['fill', ref, action.text!]
        : action.action === 'click'
          ? ['click', ref]
          : ['scroll', action.action === 'scroll_up' ? 'up' : 'down', '500'];
    // No user text in command lines, and no shell or model-supplied program.
    await this.run(['batch', '--bail', '--omit-command'], JSON.stringify([cmd]));
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.client?.terminate();
    this.server?.close();
    if (this.home) {
      await this.run(['close']).catch(() => {});
      await rm(this.home, { recursive: true, force: true }).catch(() => {});
    }
  }
}
