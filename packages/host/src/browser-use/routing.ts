import type { BrowserStart, BrowserTask } from '@ateam/shared';

// Local development has its own Inspector grant. Never send such URLs through an external task.
export function checkUrl(input: string): URL {
  const url = new URL(input);
  const host = url.hostname.replace(/\.$/, '');
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    !host.includes('.') ||
    /(?:^|\.)(localhost|local|internal|home|lan)$/.test(host) ||
    /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])|22[4-9]|23\d|24\d|25[0-5])\./.test(
      host,
    )
  ) {
    throw new Error('Use an external HTTP(S) site or the local Inspector.');
  }
  return url;
}

function replaySafe(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.search &&
    !url.hash &&
    !/(?:login|logout|callback|oauth|sso|token|invite|reset|verify|activate|confirm|unsubscribe|delete|sign[-_]?out|[a-z0-9_-]{32})/i.test(
      url.pathname,
    )
  );
}
export function route(input: Omit<BrowserStart, 'op'>, connected: boolean, work = false) {
  if (input.isolated) {
    if (input.access === 'current_page' || input.access === 'signed_in' || input.expectedAccount)
      throw Error('conflicting_browser_request');
    checkUrl(input.url ?? '');
    return 'embedded';
  }
  if (input.access === 'current_page') return connected ? 'select' : 'connect';
  const url = checkUrl(input.url ?? '');
  if (
    input.expectedAccount ||
    input.access === 'signed_in' ||
    (input.access === 'unknown' && (input.intent === 'interact' || !replaySafe(url) || connected))
  ) {
    if (work) return 'work';
    return connected ? 'chrome' : 'connect';
  }
  return 'embedded';
}
export function canRetryInChrome(
  url: string,
  intent: BrowserStart['intent'],
  status: BrowserTask['status'],
) {
  return status === 'login' && intent === 'read' && replaySafe(checkUrl(url));
}
