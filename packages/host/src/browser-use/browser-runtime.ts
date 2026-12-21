import { AGENT_PREVIEW_IMAGE_LIMIT, canWaitForBrowser } from '@ateam/shared';
import { BrowserReceipts } from './receipts.js';
import { randomUUID } from 'node:crypto';
import type {
  BrowserAct,
  BrowserCommand,
  BrowserPanelCommand,
  BrowserPanelResult,
  BrowserResult,
  BrowserStart,
  BrowserTask,
  BrowserSiteRequest,
} from '@ateam/shared';
import { canRetryInChrome, checkUrl, route } from './routing.js';
import { NativeChrome } from './native-chrome.js';
import { observe, type Driver, type Observation, type Page } from './page.js';
import { capture, sendInput } from './browser-panel.js';

export { NativeChrome, checkUrl, BrowserReceipts };
export { ScopedDriver } from './agent-browser.js';
export type { Page };
type Owner = { agentId?: string; runtimeId: string; conversationId: string; receiptScope?: string };
type Options = {
  chrome: NativeChrome;
  receipts?: BrowserReceipts;
  embedded: (url: string, profileId?: string) => Promise<Page>;
  sidebar?: {
    candidate(): { key: string; origin: string; profileId: string } | undefined;
    borrow(key: string): Promise<Page>;
  };
  work?: () => {
    granted(keys: string[], request?: BrowserSiteRequest): string | undefined;
    allow(profileId: string, key: string, remember: boolean): void;
  };
  createDriver: (page: Page, allowed: () => boolean) => Driver;
  changed: (conversationId: string) => void;
};
type Task = {
  state: BrowserTask;
  owner: Owner;
  start: BrowserStart;
  operations: Map<string, BrowserResult['effect']>;
  page?: Page;
  driver?: Driver;
  observed?: Observation;
  protectedRefs?: Set<string>;
  boundId?: string;
  profileId?: string;
  lastUsed: number;
  input: Promise<void>;
  candidates?: Map<string, string>;
  modified: boolean;
  sidebar?: BrowserTask['sidebar'];
  activityLabel?: BrowserTask['activityLabel'];
  wake?: () => void;
};
/** Only the desktop receives this hint. Identity checks always use the original value. */
export function accountHint(account?: string) {
  if (!account) return undefined;
  const letters = Array.from(account.trim());
  if (letters.length < 4) return '•••';
  return letters[0] + '•••' + letters.slice(-2).join('');
}
export class BrowserRuntime {
  private tasks = new Map<string, Task>();
  private claimed = new Set<string>();
  private grants = new Map<string, number>();
  private grantKey(t: Task, intent = t.start.intent) {
    return JSON.stringify([
      t.start.expectedAccount ?? null,
      t.owner.conversationId,
      t.owner.runtimeId,
      t.owner.agentId,
      t.owner.receiptScope,
      t.state.origin,
      intent,
    ]);
  }
  private workKey(t: Task, intent = t.start.intent) {
    return JSON.stringify([
      t.owner.receiptScope,
      t.owner.agentId,
      t.owner.conversationId,
      checkUrl(t.start.url!).origin,
      t.start.expectedAccount ?? null,
      intent,
    ]);
  }
  private grantedProfile(t: Task) {
    // The opt-in profile grant covers only an explicit signed-in task for the
    // selected agent. Account-specific, isolated and borrowed pages keep their own consent.
    const { agentId } = t.owner;
    const request =
      agentId && t.start.access === 'signed_in' && !t.start.expectedAccount
        ? { agentId, origin: checkUrl(t.start.url!).origin, intent: t.start.intent }
        : undefined;
    return this.options.work!().granted([this.workKey(t), this.workKey(t, 'interact')], request);
  }
  private allowed(t: Task) {
    const chrome = this.options.chrome;
    return (
      chrome.connected &&
      (this.grants.get(this.grantKey(t)) === chrome.connectionId ||
        this.grants.get(this.grantKey(t, 'interact')) === chrome.connectionId)
    );
  }
  private writing = new Set<string>();
  constructor(private readonly options: Options) {}
  private notify(t: Task) {
    t.wake?.();
    this.options.changed(t.owner.conversationId);
  }
  private current(t: Task) {
    return this.tasks.get(t.state.taskId) === t;
  }
  private invalidate(t: Task) {
    t.state.pageVersion++;
    t.observed = undefined;
  }
  private handoff(t: Task, status: BrowserTask['status']) {
    t.page?.mount?.(null);
    this.invalidate(t);
    t.state.owner = 'user';
    t.state.status = status;
    t.state.controlEpoch++;
    this.notify(t);
  }
  // Wait on task transitions only. No DOM access, driver, lock or page polling while a
  // human is signing in. Keep each wait below the desktop IPC deadline.
  private async waitForReturn(t: Task, ms: number) {
    if (t.wake) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        t.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      t.wake = () => {
        if (!this.current(t) || !canWaitForBrowser(t.state)) done();
      };
      t.wake();
    });
  }
  private async exclusive(
    t: Task,
    fn: () => Promise<Partial<BrowserResult> | void>,
    activity: BrowserTask['activityLabel'] = 'read',
  ): Promise<BrowserResult> {
    if (t.state.busy) return { ...t.state };
    const epoch = t.state.controlEpoch;
    t.state.busy = true;
    t.activityLabel = activity;
    t.lastUsed = Date.now();
    this.notify(t);
    try {
      const result = await fn();
      return { ...t.state, ...(t.state.controlEpoch === epoch ? result : {}), busy: false };
    } catch {
      if (this.current(t) && epoch === t.state.controlEpoch)
        this.handoff(t, t.modified ? 'unknown' : 'failed');
      return { ...t.state, busy: false };
    } finally {
      t.state.busy = false;
      t.activityLabel = undefined;
      this.notify(t);
    }
  }
  async run(owner: Owner, cmd: BrowserCommand): Promise<BrowserResult> {
    if (cmd.op === 'start') {
      if (this.tasks.size >= 12) throw Error('task_limit');
      const destination = route(cmd, this.options.chrome.connected, !!this.options.work);
      const origin = cmd.url ? checkUrl(cmd.url).origin : '';
      const state: BrowserTask = {
        taskId: randomUUID(),
        owner: 'agent',
        backend: destination === 'embedded' || destination === 'work' ? 'embedded' : 'chrome',
        ...(destination === 'work' ? { work: true } : {}),
        reason: cmd.expectedAccount ? 'account' : cmd.access,
        origin,
        controlEpoch: 1,
        pageVersion: 0,
        busy: false,
        intent: cmd.intent,
        borrowed: cmd.access === 'current_page',
        status: 'connecting',
      };
      const t: Task = {
        state,
        owner,
        start: cmd,
        lastUsed: Date.now(),
        operations: new Map(),
        input: Promise.resolve(),
        modified: false,
      };
      if (destination === 'work') t.profileId = this.grantedProfile(t);
      this.tasks.set(state.taskId, t);
      if (cmd.access === 'current_page') {
        const candidate = this.options.sidebar?.candidate();
        if (candidate && (!origin || candidate.origin === origin)) {
          // Only the trusted panel learns what page is open before explicit consent.
          t.sidebar = { key: candidate.key, origin: candidate.origin };
          state.backend = 'embedded';
          this.handoff(t, 'select');
          return { ...state };
        }
      }
      if (destination === 'work' && !t.profileId) {
        if (!this.allowed(t)) {
          this.handoff(t, 'profile');
          return { ...state };
        }
        state.backend = 'chrome';
        delete state.work;
      }
      if (
        destination === 'select' ||
        destination === 'connect' ||
        (destination === 'chrome' && !this.allowed(t))
      ) {
        this.handoff(t, destination === 'select' ? 'select' : 'connect');
        return { ...state };
      }
      return this.exclusive(t, () => this.open(t), 'open');
    }
    const t = this.tasks.get(cmd.taskId);
    if (!t && cmd.op === 'act' && owner.receiptScope) {
      const receipt = await this.options.receipts?.recover(owner.receiptScope, cmd);
      if (receipt) return receipt;
    }
    if (
      !t ||
      t.owner.conversationId !== owner.conversationId ||
      t.owner.runtimeId !== owner.runtimeId ||
      t.owner.agentId !== owner.agentId ||
      t.owner.receiptScope !== owner.receiptScope
    )
      throw Error('not_authorized');
    if (cmd.op === 'resume' && cmd.waitMs && (t.state.owner === 'user' || t.state.busy)) {
      await this.waitForReturn(t, cmd.waitMs);
      if (!this.current(t)) return { ...t.state };
    }
    if (cmd.op === 'handoff' && t.state.owner === 'agent' && t.page) {
      t.modified = true;
      this.handoff(t, 'handoff');
    }
    if (t.state.owner !== 'agent' || t.state.busy) return { ...t.state };
    if (cmd.op === 'finish') {
      if (
        t.state.backend === 'embedded' &&
        !t.state.borrowed &&
        t.modified &&
        cmd.keepPage !== false
      ) {
        this.handoff(t, 'handoff');
        return { ...t.state };
      }
      return this.exclusive(t, () => this.finish(t, cmd.keepPage || t.modified));
    }
    if (cmd.op === 'tab')
      return this.exclusive(
        t,
        async () => {
          if (t.state.controlEpoch !== cmd.controlEpoch || t.state.pageVersion !== cmd.pageVersion)
            return { stale: true };
          const page = t.page?.tabs?.()[cmd.index];
          if (!page || !t.page || !t.observed || t.state.status !== 'ready') return { stale: true };
          if (page !== t.page) {
            const before = await observe(page, t.start.expectedAccount);
            if (
              !this.current(t) ||
              t.state.controlEpoch !== cmd.controlEpoch ||
              checkUrl(before.href).origin !== t.state.origin
            )
              return { stale: true };
            await t.driver?.close();
            if (!this.current(t) || t.state.controlEpoch !== cmd.controlEpoch)
              return { stale: true };
            t.page.mount?.(null);
            t.page = page;
            t.state.activeTab = cmd.index;
            t.driver = this.createDriver(t, page);
            this.invalidate(t);
            this.notify(t);
          }
          return this.snapshot(t, {});
        },
        'tab',
      );
    if (cmd.op === 'screenshot' || cmd.op === 'activity')
      return this.exclusive(
        t,
        async () => {
          const { page, state, observed } = t;
          if (!page || !observed || state.status !== 'ready') return { stale: true };
          const valid = (o: Observation) =>
            this.current(t) &&
            t.page === page &&
            t.observed === observed &&
            state.owner === 'agent' &&
            o.document === observed.document &&
            o.href === observed.href &&
            o.fingerprint === observed.fingerprint;
          const before = await observe(page, t.start.expectedAccount);
          if (before.status !== 'ready' && this.current(t) && state.owner === 'agent') {
            this.handoff(t, before.status);
            return;
          }
          if (!valid(before)) return { stale: true };
          if (cmd.op === 'activity') return { activity: before.activity ?? [] };
          const frame = await capture(page, undefined, AGENT_PREVIEW_IMAGE_LIMIT).catch(
            () => undefined,
          );
          if (!frame?.jpeg) return { effect: 'failed' };
          const { jpeg } = frame;
          const after = await observe(page, t.start.expectedAccount);
          if (after.status !== 'ready' && this.current(t) && state.owner === 'agent') {
            this.handoff(t, after.status);
            return;
          }
          if (!valid(after)) return { stale: true };
          return { jpeg };
        },
        cmd.op === 'screenshot' ? 'screenshot' : 'read',
      );
    if (cmd.op === 'read')
      return this.exclusive(t, async () => {
        const before = await observe(t.page!, t.start.expectedAccount);
        if (before.status !== 'ready') {
          this.handoff(t, before.status);
          return;
        }
        if (!this.current(t) || t.state.owner !== 'agent') return;
        const regions = await t.driver!.read(cmd.regions);
        const after = await observe(t.page!, t.start.expectedAccount);
        if (after.status !== 'ready') {
          this.handoff(t, after.status);
          return;
        }
        if (before.document !== after.document || before.href !== after.href)
          return { stale: true };
        return { regions };
      });
    if (cmd.op === 'act') {
      if (t.operations.has(cmd.operationId))
        return { ...t.state, duplicate: true, effect: t.operations.get(cmd.operationId) };
      return this.exclusive(
        t,
        () => this.act(t, cmd),
        cmd.action === 'click' || cmd.action === 'fill' ? cmd.action : 'scroll',
      );
    }
    return this.exclusive(t, () => this.snapshot(t, cmd.op === 'snapshot' ? cmd : {}));
  }
  private createDriver(t: Task, page: Page) {
    return this.options.createDriver(
      page,
      () =>
        this.current(t) &&
        t.page === page &&
        t.state.owner === 'agent' &&
        t.state.status === 'ready' &&
        t.state.busy,
    );
  }
  private async open(
    t: Task,
    target?: string,
    sidebarKey?: string,
    fromPanel = false,
  ): Promise<Partial<BrowserResult> | void> {
    const { state, start } = t;
    const epoch = state.controlEpoch;
    const borrowed = target ?? t.boundId;
    let reserved: string | undefined;
    const reserve = (id: string) => {
      if (!this.current(t) || state.controlEpoch !== epoch || this.claimed.has(id))
        throw Error('page_busy');
      this.claimed.add(id);
      reserved = id;
    };
    let page: Page;
    try {
      page = sidebarKey
        ? await this.options.sidebar!.borrow(sidebarKey)
        : state.backend === 'embedded'
          ? await this.options.embedded(start.url!, t.profileId)
          : await this.options.chrome.page(borrowed ? state.origin : start.url, borrowed, reserve);
      if (!this.current(t) || state.controlEpoch !== epoch) {
        await page.dispose(true);
        if (reserved) this.claimed.delete(reserved);
        return;
      }
    } catch (error) {
      if (reserved) this.claimed.delete(reserved);
      throw error;
    }
    t.boundId = page.targetId;
    t.page = page;
    state.origin = checkUrl(page.href).origin;
    state.status = 'ready';
    t.driver = this.createDriver(t, page);
    if (page.tabs) {
      state.tabs = page.tabs().length;
      state.activeTab = 0;
    }
    const onEvent: import('./page.js').PageEvent = (method, params) => {
      if (!this.current(t)) return;
      if (method === 'tab-created') {
        const tab = t.page?.tabs?.()[params.index];
        if (!tab) return;
        state.tabs = t.page!.tabs!().length;
        tab.events((name, data) => {
          if (name === 'tab-created' || tab === t.page) onEvent(name, data);
        });
        this.notify(t);
        return;
      }
      if (method === 'account-navigation' && t.profileId) {
        this.accountChanged(t.profileId, t.state.taskId);
        return;
      }
      if (method === 'account-navigation') {
        if (state.origin === params.origin && page.targetId !== params.targetId) {
          this.grants.delete(this.grantKey(t, 'read'));
          this.grants.delete(this.grantKey(t, 'interact'));
          if (state.owner === 'agent') this.handoff(t, 'verify');
        }
        return;
      }
      if (state.owner === 'agent') t.driver?.event?.(method, params);
      if (method === 'closed' || method === 'Inspector.detached') {
        this.handoff(t, 'disconnected');
        return;
      }
      if (method === 'user-input' && state.owner === 'agent') {
        t.modified = true;
        this.handoff(t, 'handoff');
      }
      if (
        (method === 'Page.frameNavigated' && !params.frame?.parentId) ||
        method === 'Page.navigatedWithinDocument'
      ) {
        this.invalidate(t);
        try {
          const origin = checkUrl(params.frame?.url ?? params.url).origin;
          if (
            (state.backend === 'chrome' || state.work) &&
            origin !== state.origin &&
            state.owner === 'agent'
          )
            this.handoff(t, 'verify');
          state.origin = origin;
        } catch {
          this.handoff(t, 'denied');
        }
        this.notify(t);
      }
    };
    page.events((name, data) => {
      if (name === 'tab-created' || page === t.page) onEvent(name, data);
    });
    const first = await observe(page, start.expectedAccount);
    if (!this.current(t) || epoch !== state.controlEpoch) return;
    if (
      (state.backend === 'chrome' || state.work) &&
      start.url &&
      checkUrl(start.url).origin !== state.origin &&
      first.status === 'ready'
    ) {
      this.handoff(t, 'verify');
      return;
    }
    if (!this.current(t) || state.controlEpoch !== epoch) return;
    if (
      state.backend === 'embedded' &&
      !state.work &&
      state.reason === 'public' &&
      !start.isolated &&
      !t.modified &&
      (this.options.work || this.allowed(t)) &&
      state.origin === checkUrl(start.url!).origin &&
      canRetryInChrome(start.url!, start.intent, first.status)
    ) {
      await this.release(t, false);
      if (!this.current(t) || state.controlEpoch !== epoch) return;
      state.reason = 'login_wall';
      t.boundId = undefined;
      delete state.activeTab;
      delete state.tabs;
      if (this.options.work) {
        state.work = true;
        t.profileId = this.grantedProfile(t);
        if (!t.profileId) {
          this.handoff(t, 'profile');
          return;
        }
      } else state.backend = 'chrome';
      return this.open(t, undefined, undefined, fromPanel);
    }
    // Panel commands don't consume driver snapshots. The pending tool call takes
    // the first one after the user returns control, including any manual edits.
    if (fromPanel && first.status === 'ready') return;
    return this.snapshot(t, {}, first);
  }
  private async snapshot(
    t: Task,
    options: Partial<Extract<BrowserCommand, { op: 'snapshot' }>>,
    seen?: Observation,
  ): Promise<Partial<BrowserResult>> {
    const page = t.page!;
    const epoch = t.state.controlEpoch;
    let before = seen ?? (await observe(page, t.start.expectedAccount));
    if (options.waitForText) {
      const until = Date.now() + 5000;
      while (
        this.current(t) &&
        t.state.controlEpoch === epoch &&
        before.status === 'ready' &&
        !before.text.includes(options.waitForText) &&
        Date.now() < until
      ) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!this.current(t) || t.state.controlEpoch !== epoch || t.state.owner !== 'agent')
          return {};
        before = await observe(page, t.start.expectedAccount);
      }
    }
    if (!this.current(t) || t.state.controlEpoch !== epoch || t.state.owner !== 'agent') return {};
    if (before.status !== 'ready') {
      this.handoff(t, before.status);
      return {};
    }
    const fresh = t.observed?.document !== before.document || t.observed?.href !== before.href;
    this.invalidate(t);
    const version = t.state.pageVersion;
    const snapshot = await t.driver!.snapshot({ ...options, delta: options.delta && !fresh });
    if (!this.current(t) || t.state.controlEpoch !== epoch || version !== t.state.pageVersion)
      return { stale: true };
    const after = await observe(page, t.start.expectedAccount);
    if (!this.current(t) || epoch !== t.state.controlEpoch) return {};
    if (after.status !== 'ready') {
      this.handoff(t, after.status);
      return {};
    }
    if (
      before.document !== after.document ||
      before.href !== after.href ||
      before.fingerprint !== after.fingerprint ||
      version !== t.state.pageVersion
    )
      return { stale: true };
    t.observed = after;
    if (!options.delta || fresh || !snapshot.startsWith('{')) {
      t.protectedRefs = new Set(
        snapshot.split('\n').flatMap((line) => {
          const ref = line.match(/\bref=(e\d+)\b/)?.[1];
          return ref && requiresUser(line) ? [ref] : [];
        }),
      );
    } else if (requiresUser(snapshot)) {
      // A delta may omit the relationship between a control and its new label.
      this.invalidate(t);
      return { stale: true };
    }
    return options.waitForText
      ? { snapshot, matched: after.text.includes(options.waitForText) }
      : { snapshot };
  }
  private async act(t: Task, cmd: BrowserAct): Promise<Partial<BrowserResult>> {
    const { state, observed } = t;
    const valid = () =>
      this.current(t) &&
      state.owner === 'agent' &&
      state.controlEpoch === cmd.controlEpoch &&
      state.pageVersion === cmd.pageVersion;
    if (!observed || !valid()) return { stale: true };
    const scroll = cmd.action.startsWith('scroll');
    if (
      (!scroll && (!cmd.ref || t.start.intent !== 'interact')) ||
      (cmd.action === 'fill') !== (cmd.text !== undefined)
    )
      return { effect: 'failed' };
    if (!scroll && cmd.ref && t.protectedRefs?.has(cmd.ref.replace(/^@/, ''))) {
      this.handoff(t, 'verify');
      return {};
    }
    if (t.operations.size >= 256 || this.writing.has(state.origin)) return { effect: 'failed' };
    const origin = state.origin;
    this.writing.add(origin);
    try {
      const fresh = await observe(t.page!, t.start.expectedAccount);
      if (!valid()) return { stale: true };
      if (fresh.status !== 'ready') {
        this.handoff(t, fresh.status);
        return {};
      }
      if (observed.document !== fresh.document || observed.fingerprint !== fresh.fingerprint) {
        this.invalidate(t);
        return { stale: true };
      }
      // Reserve before dispatch. Never retry an ambiguous action on another page.
      const confirm =
        !scroll && t.owner.receiptScope
          ? await this.options.receipts?.reserve(t.owner.receiptScope, cmd, state.backend)
          : undefined;
      if (!valid()) return { stale: true };
      t.operations.set(cmd.operationId, 'unknown');
      if (!scroll) t.modified = true;
      this.invalidate(t);
      try {
        await t.driver!.act(cmd);
      } catch {
        if (validOwner(t, cmd)) this.handoff(t, 'unknown');
        return { effect: 'unknown' };
      }
      if (!this.current(t) || !validOwner(t, cmd)) return { effect: 'unknown' };
      if (cmd.expectText && !fresh.text.includes(cmd.expectText)) {
        const until = Date.now() + 1400;
        while (this.current(t) && validOwner(t, cmd) && Date.now() < until) {
          const result = await observe(t.page!, t.start.expectedAccount);
          if (result.status !== 'ready' || result.text.includes(cmd.expectText)) break;
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
      }
      if (!this.current(t) || !validOwner(t, cmd)) return { effect: 'unknown' };
      const snapshot = await this.snapshot(t, {});
      const confirmed =
        cmd.expectText &&
        !fresh.text.includes(cmd.expectText) &&
        t.observed?.text.includes(cmd.expectText);
      const effect = confirmed ? 'confirmed' : 'unknown';
      if (confirmed) await confirm?.();
      t.operations.set(cmd.operationId, effect);
      return { ...snapshot, effect };
    } finally {
      this.writing.delete(origin);
    }
  }
  async panel(cmd: BrowserPanelCommand): Promise<BrowserPanelResult> {
    if (cmd.type === 'list')
      return {
        tasks: [...this.tasks.values()]
          .filter((t) => t.owner.conversationId === cmd.conversationId)
          .map((t) => ({
            ...t.state,
            ...(t.state.work && !t.state.borrowed && !t.modified ? { canUseChrome: true } : {}),
            sidebar: t.sidebar,
            activityLabel: t.activityLabel,
            requesterId: t.owner.agentId,
            expectedAccount: accountHint(t.start.expectedAccount),
          })),
      };
    const t = this.tasks.get(cmd.taskId);
    if (!t || t.state.controlEpoch !== cmd.controlEpoch) {
      if (cmd.type === 'mount' || cmd.type === 'frame') return {};
      throw Error('stale_task');
    }
    const { state, page } = t;
    const live = () =>
      this.current(t) && t.page === page && state.controlEpoch === cmd.controlEpoch;
    if (cmd.type !== 'frame' && cmd.type !== 'mount') t.lastUsed = Date.now();
    if (cmd.type === 'tabs' && state.status === 'select' && state.backend === 'chrome') {
      const tabs = await this.options.chrome.tabs();
      if (!live()) return {};
      const available = tabs.filter(
        (tab) => !this.claimed.has(tab.targetId) && (!state.origin || tab.origin === state.origin),
      );
      t.candidates = new Map(available.map((tab) => [tab.targetId, tab.origin]));
      return { tabs: available };
    }
    if (
      cmd.type === 'frame' &&
      (state.backend === 'embedded' || !page || ['disconnected', 'denied'].includes(state.status))
    )
      return {};
    if (cmd.type === 'frame' && page) {
      const pageVersion = state.pageVersion;
      const image = await capture(page, cmd.previous).catch((error) => {
        if (!live()) return {};
        throw error;
      });
      return live() && pageVersion === state.pageVersion ? { ...image, pageVersion } : {};
    }
    if (cmd.type === 'mount' && page?.mount && state.status !== 'denied') {
      page.mount(cmd.bounds, state.owner === 'user');
      return {};
    }
    if (cmd.type === 'control' && cmd.action === 'take' && page && state.owner === 'agent') {
      t.modified = true;
      this.handoff(t, 'handoff');
      return {};
    }
    if (state.busy) throw Error('busy');
    if (cmd.type === 'control' && cmd.action === 'finish') {
      await this.finish(t, true);
      return {};
    }
    if (state.owner !== 'user') throw Error('no_control');
    if (
      cmd.type === 'switch' &&
      page?.tabs &&
      ['handoff', 'login', 'verify'].includes(state.status)
    ) {
      const tab = page.tabs()[cmd.index];
      if (!tab) throw Error('tab_unavailable');
      if (tab === page) return {};
      page.mount?.(null);
      t.page = tab;
      state.activeTab = cmd.index;
      this.invalidate(t);
      state.controlEpoch++;
      state.status = 'handoff';
      const prior = t.driver;
      t.driver = undefined;
      this.notify(t);
      await prior?.close();
      return {};
    }
    if (state.status === 'select' && t.sidebar) {
      if (cmd.type === 'use_chrome') {
        t.sidebar = undefined;
        state.backend = 'chrome';
        this.handoff(t, this.options.chrome.connected ? 'select' : 'connect');
        return {};
      }
      if (cmd.type !== 'bind_sidebar') throw Error('select_page');
      const livePage = this.options.sidebar?.candidate();
      if (
        !livePage ||
        cmd.key !== t.sidebar.key ||
        cmd.key !== livePage.key ||
        t.sidebar.origin !== livePage.origin
      ) {
        if (livePage && (!state.origin || livePage.origin === state.origin)) {
          t.sidebar = { key: livePage.key, origin: livePage.origin };
          this.handoff(t, 'select');
        } else {
          t.sidebar = undefined;
          state.backend = 'chrome';
          this.handoff(t, this.options.chrome.connected ? 'select' : 'connect');
        }
        throw Error('stale_page');
      }
      t.sidebar = undefined;
      state.work = true;
      state.origin = livePage.origin;
      t.start = { ...t.start, url: livePage.origin };
      t.profileId = livePage.profileId;
      await this.retry(t, undefined, cmd.key);
      return {};
    }
    if (state.status === 'profile' && this.options.work) {
      if (cmd.type === 'authorize') {
        this.options.work().allow(cmd.profileId, this.workKey(t), cmd.remember);
        t.profileId = cmd.profileId;
        await this.retry(t);
        return {};
      }
    }
    if (
      cmd.type === 'use_chrome' &&
      state.work &&
      !state.borrowed &&
      ['profile', 'failed', 'login', 'denied', 'verify'].includes(state.status) &&
      !t.modified &&
      t.start.url
    ) {
      if (t.page) {
        state.busy = true;
        try {
          await this.release(t, false);
        } finally {
          state.busy = false;
        }
      }
      if (!this.current(t)) return {};
      t.profileId = undefined;
      state.backend = 'chrome';
      state.origin = checkUrl(t.start.url).origin;
      delete state.work;
      delete state.activeTab;
      delete state.tabs;
      this.handoff(t, 'connect');
      return {};
    }
    if (cmd.type === 'bind' && state.status === 'select') {
      const origin = t.candidates?.get(cmd.targetId);
      if (!origin || this.claimed.has(cmd.targetId)) throw Error('unavailable_tab');
      state.origin = origin;
      t.candidates = undefined;
      await this.retry(t, cmd.targetId);
      return {};
    }
    if (cmd.type === 'control' && cmd.action === 'retry') {
      if (
        !this.options.chrome.connected ||
        state.backend !== 'chrome' ||
        !['connect', 'disconnected', 'failed'].includes(state.status)
      )
        throw Error('connect_chrome');
      if (state.borrowed && !t.boundId) {
        state.status = 'select';
        this.notify(t);
      } else {
        if (!state.borrowed) this.grants.set(this.grantKey(t), this.options.chrome.connectionId);
        await this.retry(t);
      }
      return {};
    }
    if (!page) throw Error('page_unavailable');
    if (cmd.type === 'control' && cmd.action === 'focus') {
      await page.focus?.();
      return {};
    }
    if (cmd.type === 'control' && cmd.action === 'return') {
      if (page.tabs?.().some((tab) => tab.signingIn?.())) throw Error('login_in_progress');
      await this.exclusive(t, async () => {
        await t.input;
        page.mount?.(null);
        await t.driver?.close();
        if (!live()) return;
        t.driver = this.createDriver(t, page);
        const info = await observe(page, t.start.expectedAccount);
        if (!live()) return;
        if (t.profileId && checkUrl(info.href).origin !== checkUrl(t.start.url!).origin) {
          this.handoff(t, 'verify');
          return;
        }
        if (info.status !== 'ready') {
          this.handoff(t, info.status);
          return;
        }
        this.invalidate(t);
        state.controlEpoch++;
        state.owner = 'agent';
        state.status = 'ready';
        state.origin = checkUrl(info.href).origin;
      });
      return {};
    }
    if (
      (cmd.type === 'pointer' || cmd.type === 'key') &&
      state.backend === 'chrome' &&
      state.status !== 'denied'
    ) {
      const valid = () => live() && cmd.pageVersion === state.pageVersion;
      if (!valid()) throw Error('stale_frame');
      t.modified = true;
      const next = t.input.then(() => sendInput(page, cmd, valid));
      t.input = next.catch(() => {});
      await next;
      return {};
    }
    throw Error('invalid_operation');
  }
  private async retry(t: Task, id?: string, sidebarKey?: string) {
    // Invalidate old panel commands before exclusive records the error boundary.
    t.state.controlEpoch++;
    await this.exclusive(
      t,
      async () => {
        if (t.page) await this.release(t, true);
        if (!this.current(t)) return;
        t.state.owner = 'agent';
        t.state.status = 'connecting';
        this.notify(t);
        await this.open(t, id, sidebarKey, true);
      },
      'open',
    );
  }
  private async release(t: Task, keep: boolean) {
    const { page, driver } = t;
    t.driver = undefined;
    t.page = undefined;
    this.invalidate(t);
    await Promise.allSettled([driver?.close(), page?.dispose(keep || t.state.borrowed)]);
    if (page && t.state.backend === 'chrome') this.claimed.delete(page.targetId);
  }
  private async finish(t: Task, keep: boolean) {
    this.tasks.delete(t.state.taskId);
    t.state.status = 'finished';
    t.state.controlEpoch++;
    this.notify(t);
    await this.release(t, keep);
  }
  expire() {
    for (const t of this.tasks.values()) {
      if (t.state.busy) continue;
      const idle = Date.now() - t.lastUsed;
      if (!t.page && idle > 300000) {
        void this.finish(t, true);
        continue;
      }
      if (t.state.owner !== 'agent' || idle <= 900000) continue;
      if (t.modified && t.state.backend === 'embedded') this.handoff(t, 'handoff');
      else void this.finish(t, true);
    }
  }
  accountChanged(profileId: string, exceptTaskId?: string) {
    for (const peer of this.tasks.values()) {
      if (
        peer.profileId === profileId &&
        peer.state.taskId !== exceptTaskId &&
        peer.page &&
        peer.state.owner === 'agent'
      )
        this.handoff(peer, 'verify');
    }
  }
  async revokeProfile(profileId: string) {
    // finish invalidates task identity and control epochs before awaiting page cleanup.
    const tasks = [...this.tasks.values()].filter((t) => t.profileId === profileId);
    await Promise.all(tasks.map((t) => this.finish(t, true)));
  }
  inUse(profileId: string) {
    return [...this.tasks.values()].some((t) => t.profileId === profileId);
  }
  async reset() {
    this.grants.clear();
    const closed = [...this.tasks.values()].map((t) => this.finish(t, true));
    this.options.chrome.disconnect();
    await Promise.allSettled(closed);
  }
}
function requiresUser(label: string) {
  return /支付|付款|转账|下单|购买|永久删除|批准|验证码|密码|\b(pay|purchase|place order|transfer money|delete permanently|approve|passcode|password|one-time code)\b/i.test(
    label,
  );
}
function validOwner(t: Task, cmd: BrowserAct) {
  return t.state.controlEpoch === cmd.controlEpoch && t.state.owner === 'agent';
}
