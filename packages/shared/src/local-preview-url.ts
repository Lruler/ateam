import { extractRawAuthorityHost, isLoopbackHost } from './server-url.js';

/** A local development page can include a path, query and fragment. */
export function parseLocalPreviewUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) {
    return null;
  }
  const rawHost = extractRawAuthorityHost(value);
  if (!rawHost || !isLoopbackHost(rawHost)) return null;

  try {
    const url = new URL(value);
    return isLoopbackHost(url.hostname) && url.port !== '0' ? url : null;
  } catch {
    return null;
  }
}
