import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { checkUrl } from './routing.js';
import type { Page, PageEvent } from './page.js';

export function chromeEndpoint(file: string) {
  const [port, path] = file.trim().split(/\r?\n/);
  if (
    !port ||
    !/^\d{1,5}$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535 ||
    !path ||
    !/^\/devtools\/browser(?:\/[a-z0-9-]+)?$/i.test(path)
  )
    throw Error('invalid_chrome_endpoint');
  return `ws://127.0.0.1:${port}${path}`;
}

type Target = {
  targetId: string;
  url: string;
  title: string;
  type: string;
  browserContextId?: string;
};
type Entry = { resolve: (value: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

// One user-approved connection. Never discover ports by scanning, launch Chrome,
// import credentials or pass the browser socket to the driver.
export class NativeChrome {
  private ws?: WebSocket;
  private seq = 0;
  private pending = new Map<number, Entry>();
  private sessions = new Map<string, PageEvent>();
  private connecting?: Promise<void>;
  private generation = 0;
  private approved = false;
  constructor(private readonly profile: string) {}
  get connectionId() {
    return this.generation;
  }
  get connected() {
    return this.approved && this.ws?.readyState === WebSocket.OPEN;
  }
  connect() {
    if (this.connected) return Promise.resolve();
    return (this.connecting ??= this.open(this.generation).finally(() => {
      this.connecting = undefined;
    }));
  }
  private async open(generation: number) {
    const endpoint = chromeEndpoint(
      await readFile(join(this.profile, 'DevToolsActivePort'), 'utf8'),
    );
    if (generation !== this.generation) throw Error('canceled');
    const ws = new WebSocket(endpoint, {
      handshakeTimeout: 45000,
      maxPayload: 32 * 1024 * 1024,
      perMessageDeflate: false,
    });
    this.ws = ws;
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      if (this.ws === ws) this.disconnect();
    });
    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      try {
        const msg = JSON.parse(data.toString());
        if (!msg.id) {
          if (msg.method === 'Target.targetInfoChanged' || msg.method === 'Target.targetCreated') {
            // Invalidate sibling tasks on recognizable sign-in/out navigations. Do not
            // forward target metadata, titles or full URLs to clients or persist them.
            const info = msg.params?.targetInfo;
            if (info?.type === 'page' && URL.canParse(info.url)) {
              const url = new URL(info.url);
              if (
                /\/(?:login|logout|sign[-_]?in|sign[-_]?out|switch[-_]?account|account\/switch)(?:\/|$)/i.test(
                  url.pathname,
                )
              ) {
                for (const receive of this.sessions.values())
                  receive('account-navigation', { origin: url.origin, targetId: info.targetId });
              }
            }
            return;
          }
          if (msg.method === 'Target.detachedFromTarget') {
            this.sessions.get(msg.params.sessionId)?.('closed', {});
            this.sessions.delete(msg.params.sessionId);
          } else this.sessions.get(msg.sessionId)?.(msg.method, msg.params ?? {});
          return;
        }
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        clearTimeout(waiter.timer);
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(Error('chrome_command_failed'));
        else waiter.resolve(msg.result);
      } catch {
        ws.terminate();
      }
    });
    await once(ws, 'open');
    try {
      const { product } = await this.send('Browser.getVersion');
      if (!/Chrome\//.test(product) || this.ws !== ws) throw Error('invalid_browser');
      await this.send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'page' }] });
      if (this.ws !== ws) throw Error('disconnected');
      this.approved = true;
    } catch (e) {
      if (this.ws === ws) this.disconnect();
      throw e;
    }
  }
  disconnect() {
    this.approved = false;
    this.generation++;
    const ws = this.ws;
    this.ws = undefined;
    ws?.terminate();
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(Error('disconnected'));
    }
    this.pending.clear();
    for (const event of this.sessions.values()) event('closed', {});
    this.sessions.clear();
  }
  private send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(Error('connect_chrome'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('chrome_timeout'));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async tabs() {
    const { targetInfos } = (await this.send('Target.getTargets')) as { targetInfos: Target[] };
    return targetInfos.flatMap(({ type, targetId, title, url }) => {
      if (type !== 'page') return [];
      try {
        return [{ targetId, title: title.slice(0, 140), origin: checkUrl(url).origin }];
      } catch {
        return [];
      }
    });
  }
  async page(
    url: string | undefined,
    borrowedId: string | undefined,
    reserve: (targetId: string) => void,
  ): Promise<Page> {
    const ws = this.ws;
    const targetId: string =
      borrowedId ??
      (await this.send('Target.createTarget', { url: 'about:blank', background: true })).targetId;
    const check = () => {
      if (ws !== this.ws || !this.connected) throw Error('disconnected');
    };
    check();
    reserve(targetId);
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    // Ignore only a matching synthetic input while its exact CDP call is pending.
    const synthetic = new Set<{ type: string }>();
    const call = async (method: string, params: object = {}) => {
      check();
      const type = (params as { type?: string }).type;
      const input =
        method === 'Input.dispatchMouseEvent'
          ? type === 'mousePressed'
            ? 'pointerdown'
            : type === 'mouseWheel'
              ? 'wheel'
              : ''
          : method === 'Input.dispatchKeyEvent' && (type === 'keyDown' || type === 'rawKeyDown')
            ? 'keydown'
            : '';
      const marker = { type: input };
      if (input) synthetic.add(marker);
      try {
        return await this.send(method, params, sessionId);
      } finally {
        synthetic.delete(marker);
      }
    };
    // Only dispatch a signal. Never forward the user's keys or form values.
    const binding = 'ateam_' + randomUUID().replaceAll('-', '');
    const worldName = binding + '_input';
    let identifier: string | undefined;
    let inputContext: number | undefined;
    const dispose = async (keep: boolean) => {
      this.sessions.delete(sessionId);
      if (ws !== this.ws) return;
      if (identifier) {
        await call('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
        if (inputContext !== undefined)
          await call('Runtime.evaluate', {
            expression: 'globalThis.__ateamAbort?.abort()',
            contextId: inputContext,
          }).catch(() => {});
      }
      if (ws !== this.ws) return;
      await this.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      if (!borrowedId && !keep && ws === this.ws)
        await this.send('Target.closeTarget', { targetId }).catch(() => {});
    };
    try {
      await call('Page.enable');
      if (!borrowedId) {
        const result = await call('Page.navigate', { url: checkUrl(url!).href });
        if (result.errorText) throw Error('navigation_failed');
        const until = Date.now() + 8000;
        while (Date.now() < until) {
          const { frameTree } = await call('Page.getFrameTree');
          if (
            frameTree.frame.loaderId === result.loaderId &&
            frameTree.frame.url !== 'about:blank'
          ) {
            const { result: state } = await call('Runtime.evaluate', {
              expression: 'document.readyState',
            });
            if (state.value !== 'loading') break;
          }
          await new Promise((r) => setTimeout(r, 80));
        }
      }
      const { frameTree } = await call('Page.getFrameTree');
      const href = checkUrl(frameTree.frame.url).href;
      if (borrowedId && url && checkUrl(url).origin !== checkUrl(href).origin)
        throw Error('wrong_origin');
      await call('Runtime.enable');
      await call('Runtime.addBinding', { name: binding, executionContextName: worldName });
      const source = `(()=>{
        if(window!==top)return;
        const abort=globalThis.__ateamAbort=new AbortController();
        for(const type of ['pointerdown','keydown','wheel']){
          addEventListener(type,e=>{if(e.isTrusted)globalThis.${binding}(type)},{capture:true,passive:true,signal:abort.signal});
        }
      })()`;
      ({ identifier } = await call('Page.addScriptToEvaluateOnNewDocument', {
        worldName,
        source,
        runImmediately: true,
      }));
      inputContext = (
        await call('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName })
      ).executionContextId;
      return {
        targetId,
        href,
        call,
        dispose,
        events: (listener) => {
          check();
          this.sessions.set(sessionId, (method, params) => {
            if (
              method === 'Runtime.executionContextCreated' &&
              params.context?.name === worldName &&
              params.context.auxData?.frameId === frameTree.frame.id
            )
              inputContext = params.context.id;
            if (method === 'Runtime.bindingCalled' && params.name === binding) {
              const own = [...synthetic].find((item) => item.type === params.payload);
              if (own) synthetic.delete(own);
              else listener('user-input', {});
            } else listener(method, params);
          });
        },
        focus: async () => {
          check();
          await this.send('Target.activateTarget', { targetId });
        },
      };
    } catch (e) {
      await dispose(true);
      throw e;
    }
  }
}
