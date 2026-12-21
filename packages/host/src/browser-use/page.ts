import type { BrowserAct, BrowserCommand, BrowserTask } from '@ateam/shared';
import { checkUrl } from './routing.js';
import { createHash } from 'node:crypto';

export type PageEvent = (method: string, params: Record<string, any>) => void;
export interface Page {
  targetId: string;
  href: string;
  call(method: string, params?: object): Promise<any>;
  events(listener: PageEvent): void;
  dispose(keep: boolean): Promise<void>;
  focus?(): Promise<void>;
  tabs?(): readonly Page[];
  signingIn?(): boolean;
  mount?(
    bounds: { x: number; y: number; width: number; height: number } | null,
    manual?: boolean,
  ): void;
}
export interface Driver {
  event?: PageEvent;
  snapshot(options: Partial<Extract<BrowserCommand, { op: 'snapshot' }>>): Promise<string>;
  read(regions: string[]): Promise<string[]>;
  act(action: BrowserAct): Promise<void>;
  close(): Promise<void>;
}

export type Observation = {
  href: string;
  document: string;
  fingerprint: string;
  status: BrowserTask['status'];
  text: string;
  activity?: import('@ateam/shared').BrowserResult['activity'];
};
// A fixed, bounded probe runs in an isolated world. No form values, storage or
// cookies are read. A sign-in link on a public article is not a login wall.
export async function observe(page: Page, expectedAccount?: string): Promise<Observation> {
  const {
    frameTree: { frame },
  } = await page.call('Page.getFrameTree');
  const href = checkUrl(frame.url).href;
  const { executionContextId } = await page.call('Page.createIsolatedWorld', {
    frameId: frame.id,
    worldName: 'ateam-read',
  });
  const { result } = await page.call('Runtime.evaluate', {
    contextId: executionContextId,
    returnByValue: true,
    expression: `(()=>{const visible=s=>Array.from(document.querySelectorAll(s)).some(e=>e.getClientRects().length);
      return {text:(document.body?.innerText||'').slice(0,32000),title:document.title.slice(0,200),
      activity:performance.getEntriesByType('resource').filter(e=>['fetch','xmlhttprequest'].includes(e.initiatorType)&&e.name.startsWith(location.origin+'/')).slice(-30).map(e=>({type:e.initiatorType,status:e.responseStatus||0,durationMs:Math.max(0,Math.round(e.duration))})),
      password:visible('input[type=password],input[autocomplete=one-time-code]'),
      verification:visible('iframe[src*="captcha"],[data-sitekey]'),
      identity:Array.from(document.querySelectorAll('header, [role=banner], [data-account], [data-user-name], [aria-label*=account i]')).slice(0,20).map(el=>el.innerText?.slice(0,800)||''),
      heading:document.querySelector('h1,[role=heading]')?.innerText?.slice(0,160)||'',
      code:performance.getEntriesByType('navigation')[0]?.responseStatus,
      structure:Array.from(document.querySelectorAll('button,input,a,select,textarea,[role]')).slice(0,600).map(e=>[e.tagName,e.id,e.getAttribute('name'),e.getAttribute('href'),e.getAttribute('aria-label'),e.disabled,e.innerText?.slice(0,100)])}})()`,
  });
  const {
    text,
    title,
    password,
    verification,
    heading,
    structure,
    code,
    identity = [],
  } = result.value;
  const lead = heading || title;
  let status: BrowserTask['status'] = 'ready';
  if (code === 403 || /^(403\b|access denied|forbidden|无权访问|没有访问权限)/i.test(lead))
    status = 'denied';
  else if (verification || /captcha|verify you are human|人机验证|安全验证/i.test(lead))
    status = 'verify';
  else if (
    password ||
    code === 401 ||
    (/^(?:sign in|log in|login|need login|请先登录|登录后继续|登录)(?:$|[\s·，])/i.test(
      lead.trim(),
    ) &&
      text.length < 1800)
  )
    status = 'login';
  else if (
    expectedAccount &&
    !(identity as string[]).some(
      (line) =>
        line.split(/\s+/).includes(expectedAccount) ||
        line.split('\n').some((part) => part.trim() === expectedAccount),
    )
  )
    status = 'verify';
  return {
    href,
    document: frame.loaderId,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([href, structure, identity]))
      .digest('hex'),
    text,
    status,
    activity: result.value.activity,
  };
}
