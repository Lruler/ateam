import { z } from 'zod';

const taskId = z.string().uuid();
const version = z.number().int().nonnegative();
const region = z
  .string()
  .max(180)
  .regex(/^[a-zA-Z#.\[]+[\w#.\s:[\]="'-]*$/);
const ref = z.string().regex(/^@?e[0-9]{1,7}$/);
export const BrowserCommandSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('start'),
      url: z.string().max(4096).optional(),
      access: z.enum(['public', 'signed_in', 'current_page', 'unknown']),
      intent: z.enum(['read', 'interact']),
      isolated: z.boolean().optional(),
      expectedAccount: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('snapshot'),
      taskId,
      interactive: z.boolean().optional(),
      delta: z.boolean().optional(),
      waitForText: z.string().trim().min(1).max(180).optional(),
      selector: region.optional(),
    })
    .strict(),
  z.object({ op: z.literal('screenshot'), taskId }).strict(),
  z.object({ op: z.literal('activity'), taskId }).strict(),
  z
    .object({
      op: z.literal('tab'),
      taskId,
      index: z.number().int().min(0).max(7),
      controlEpoch: version,
      pageVersion: version,
    })
    .strict(),
  z.object({ op: z.literal('read'), taskId, regions: z.array(region).min(1).max(5) }).strict(),
  z
    .object({
      op: z.literal('act'),
      taskId,
      pageVersion: version,
      controlEpoch: version,
      operationId: z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
      action: z.enum(['click', 'fill', 'scroll_down', 'scroll_up']),
      ref: ref.optional(),
      text: z.string().max(4000).optional(),
      expectText: z.string().trim().min(1).max(180).optional(),
    })
    .strict(),
  z.object({ op: z.literal('handoff'), taskId }).strict(),
  z
    .object({
      op: z.literal('resume'),
      taskId,
      waitMs: z.number().int().min(0).max(8000).optional(),
    })
    .strict(),
  z.object({ op: z.literal('finish'), taskId, keepPage: z.boolean().optional() }).strict(),
]);
export type BrowserCommand = z.infer<typeof BrowserCommandSchema>;
export type BrowserStart = Extract<BrowserCommand, { op: 'start' }>;
export type BrowserAct = Extract<BrowserCommand, { op: 'act' }>;

export const BrowserTaskSchema = z.object({
  taskId,
  backend: z.enum(['embedded', 'chrome']),
  work: z.boolean().optional(),
  tabs: z.number().int().min(1).max(8).optional(),
  activeTab: z.number().int().min(0).max(7).optional(),
  origin: z.string().max(512),
  owner: z.enum(['agent', 'user']),
  controlEpoch: version,
  pageVersion: version,
  status: z.enum([
    'profile',
    'connecting',
    'connect',
    'select',
    'ready',
    'login',
    'verify',
    'denied',
    'disconnected',
    'handoff',
    'unknown',
    'finished',
    'failed',
  ]),
  reason: z.enum(['public', 'signed_in', 'current_page', 'unknown', 'login_wall', 'account']),
  intent: z.enum(['read', 'interact']),
  borrowed: z.boolean(),
  busy: z.boolean(),
});
// Desktop display hints are never taken from a model command or returned in tool output.
export type BrowserTask = z.infer<typeof BrowserTaskSchema> & {
  canUseChrome?: boolean;
  sidebar?: { key: string; origin: string };
  activityLabel?: 'open' | 'read' | 'click' | 'fill' | 'scroll' | 'tab' | 'screenshot';
  requesterId?: string;
  expectedAccount?: string;
};
export function canWaitForBrowser(task: Pick<BrowserTask, 'busy' | 'owner' | 'status'>) {
  return (
    task.status !== 'finished' &&
    (task.busy ||
      (task.owner === 'user' &&
        ['profile', 'login', 'verify', 'handoff', 'select', 'connect'].includes(task.status)))
  );
}
export const BrowserResultSchema = BrowserTaskSchema.extend({
  jpeg: z.string().min(1).max(700000).optional(),
  activity: z
    .array(
      z.object({
        type: z.enum(['fetch', 'xmlhttprequest']),
        status: z.number().int(),
        durationMs: z.number().int().nonnegative(),
      }),
    )
    .max(30)
    .optional(),
  regions: z.array(z.string().max(3000)).max(5).optional(),
  snapshot: z.string().max(32000).optional(),
  effect: z.enum(['confirmed', 'unknown', 'failed']).optional(),
  duplicate: z.boolean().optional(),
  stale: z.boolean().optional(),
  matched: z.boolean().optional(),
}).strict();
export type BrowserResult = z.infer<typeof BrowserResultSchema>;

const control = { taskId, controlEpoch: version };
export const BrowserPanelCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list'), conversationId: z.string().min(1).max(160) }).strict(),
  z
    .object({ type: z.literal('switch'), ...control, index: z.number().int().min(0).max(7) })
    .strict(),
  z
    .object({
      type: z.literal('authorize'),
      ...control,
      profileId: z.string().uuid(),
      remember: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal('use_chrome'), ...control }).strict(),
  z.object({ type: z.literal('bind_sidebar'), ...control, key: z.string().uuid() }).strict(),
  z.object({ type: z.literal('tabs'), ...control }).strict(),
  z.object({ type: z.literal('bind'), ...control, targetId: z.string().min(1).max(128) }).strict(),
  z
    .object({
      type: z.literal('control'),
      ...control,
      action: z.enum(['take', 'return', 'focus', 'finish', 'retry']),
    })
    .strict(),
  z
    .object({ type: z.literal('frame'), ...control, previous: z.string().max(64).optional() })
    .strict(),
  z
    .object({
      type: z.literal('mount'),
      ...control,
      bounds: z.object({ x: version, y: version, width: version, height: version }).nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('pointer'),
      ...control,
      pageVersion: version,
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      deltaY: z.number().min(-2000).max(2000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('key'),
      ...control,
      pageVersion: version,
      key: z.string().min(1).max(128),
      literal: z.boolean().optional(),
    })
    .strict(),
]);
export type BrowserPanelCommand = z.infer<typeof BrowserPanelCommandSchema>;
export type BrowserPanelResult = {
  tasks?: BrowserTask[];
  tabs?: { targetId: string; title: string; origin: string }[];
  jpeg?: string;
  digest?: string;
  pageVersion?: number;
};
// Trusted desktop controls only. No browser task or model accepts these actions.
const sidebarId = z.string().uuid();
export const SidebarBrowserCommandSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('navigate'),
      id: sidebarId,
      url: z.string().url().max(8192),
      profileId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('mount'),
      id: sidebarId,
      bounds: z.object({ x: version, y: version, width: version, height: version }).nullable(),
    })
    .strict(),
  z.object({ op: z.literal('back'), id: sidebarId }).strict(),
  z.object({ op: z.literal('forward'), id: sidebarId }).strict(),
  z.object({ op: z.literal('reload'), id: sidebarId }).strict(),
  z.object({ op: z.literal('close'), id: sidebarId }).strict(),
]);
export type SidebarBrowserCommand = z.infer<typeof SidebarBrowserCommandSchema>;
export type SidebarBrowserState = {
  shared?: boolean;
  id: string;
  url: string;
  loading: boolean;
  failed: boolean;
  back: boolean;
  forward: boolean;
};

const chromeSource = z.string().regex(/^(?:Default|Profile [0-9]{1,6})$/);
const chosenSites = z.array(z.string().min(1).max(512)).min(1).max(128);
export const BrowserSiteAccessSchema = z
  .object({
    agentId: z.string().trim().min(1).max(160),
    intent: z.enum(['read', 'interact']),
    sites: chosenSites,
  })
  .strict();
export type BrowserSiteAccess = z.infer<typeof BrowserSiteAccessSchema>;
export type BrowserSiteRequest = Omit<BrowserSiteAccess, 'sites'> & { origin: string };
export type ChromeSitePreview = {
  source: string;
  bookmarks: string[];
  startup: string[];
  frequent: string[];
  cookieSites?: string[];
  cookiesUnavailable?: boolean;
  historyUnavailable?: boolean;
  reimport?: boolean;
};

export const BrowserProfileActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('profiles') }).strict(),
  z.object({ kind: z.literal('sources') }).strict(),
  z
    .object({
      kind: z.literal('preview_import'),
      source: chromeSource,
      history: z.boolean(),
      cookies: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('import'),
      attempt: z.string().uuid().optional(),
      source: chromeSource,
      sites: chosenSites.optional(),
      access: BrowserSiteAccessSchema.optional(),
      cookies: z.boolean().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('cancel_import'), attempt: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('create'), name: z.string().trim().min(1).max(48) }).strict(),
  z.object({ kind: z.literal('open'), id: z.string().uuid(), site: z.string().max(512) }).strict(),
  z.object({ kind: z.literal('choose'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('revoke'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('clear'), id: z.string().uuid() }).strict(),
]);
export type BrowserSetupAction =
  | 'status'
  | 'connect'
  | 'disconnect'
  | z.infer<typeof BrowserProfileActionSchema>;
export type BrowserProfile = {
  id: string;
  name: string;
  sites: string[];
  permissions: number;
  access?: BrowserSiteAccess;
};
export type BrowserSetup = {
  connected: boolean;
  available: boolean;
  supported: boolean;
  profiles?: BrowserProfile[];
  active?: string;
  sources?: { id: string; name: string }[];
  importPreview?: ChromeSitePreview;
  cookieImport?: ChromeCookieImportResult;
};

export type ChromeCookieImportResult = {
  imported: number;
  skipped: number;
  failed: number;
};
