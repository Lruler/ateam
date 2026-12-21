import { parseLocalPreviewUrl } from "@ateam/shared";

export function browserAddress(input: string): { kind: "web" | "local"; url: string } | null {
  const text = input.trim();
  if (!text || text.length > 4096 || /[\u0000-\u001f\\]/.test(text)) return null;
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(text);
  const explicit = /^https?:\/\//i.test(text);
  const host = /^[^\s/:?#@]+\.[^\s/:?#@]+(?::\d+)?(?:[/?#]|$)/u.test(text);
  if (!loopback && !explicit && !host) {
    if (/^[a-z][\w+.-]*:/i.test(text) || /^(?:\/|[^\s]+@)/.test(text)) return null;
    const search = new URL("https://www.bing.com/search");
    search.searchParams.set("q", text);
    return { kind: "web", url: search.href };
  }
  const href = explicit ? text : (loopback ? "http://" : "https://") + text;
  try {
    const url = new URL(href);
    if (url.username || url.password || url.port === "0") return null;
    const local = parseLocalPreviewUrl(href);
    if (local) return { kind: "local", url: local.href };
    if (!url.hostname.includes(".") || /^127\./.test(url.hostname)) return null;
    return { kind: "web", url: url.href };
  } catch {
    return null;
  }
}
