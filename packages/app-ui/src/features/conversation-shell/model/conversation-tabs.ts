/** Ordered tabs for a conversation. Persistence lives in place-memory.ts. */
export type Tab =
  | { kind: "chat" }
  | {
      kind: "attachment";
      /** The attachment's id — the whole identity of an attachment tab, so
       *  opening the same attachment twice de-dupes to one tab
       *  ({@link addTab}). */
      attachmentId: string;
      /** Presented tab label. */
      filename: string;
      /** Decides how the previewer renders the body (md vs sandboxed html). */
      contentType: string;
    };

/** Every conversation has a Chat tab. Attachment previews open from messages. */
export const DEFAULT_TABS: readonly Tab[] = [{ kind: "chat" }];

export function isRemovable(tab: Tab): boolean {
  return tab.kind === "attachment";
}

/** Stable React key, active-tab selector and dedupe identity. */
export function tabKey(tab: Tab): string {
  return tab.kind === "attachment" ? `attachment:${tab.attachmentId}` : "chat";
}

/** The key of the leading tab in an order. */
function firstTabKey(tabs: readonly Tab[]): string {
  const first = tabs[0];
  return first ? tabKey(first) : "chat";
}

/** Preserve the first occurrence of each tab and restore Chat if missing. */
export function normalizeTabs(tabs: readonly Tab[]): Tab[] {
  const out: Tab[] = [];
  const seen = new Set<string>();
  for (const tab of tabs) {
    const key = tabKey(tab);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tab);
  }
  if (!seen.has("chat")) out.push({ kind: "chat" });
  return out;
}

/**
 * Add a custom tab, or focus the existing one — the DATA half of open-or-focus.
 * De-dupes on identity ({@link tabKey}): re-adding an attachment already open
 * returns the list UNCHANGED (same array reference) so a caller can cheaply
 * detect "already there → just make it active" and never grows a duplicate.
 * A genuinely new tab is appended after the current last tab.
 */
export function addTab(tabs: readonly Tab[], next: Tab): Tab[] {
  const nextKey = tabKey(next);
  if (tabs.some((t) => tabKey(t) === nextKey)) return tabs as Tab[];
  return [...tabs, next];
}

/**
 * Close an attachment preview without removing the attachment from its message.
 * Requests for Chat or an absent key leave the order unchanged.
 */
export function removeTab(tabs: readonly Tab[], key: string): Tab[] {
  const target = tabs.find((t) => tabKey(t) === key);
  if (!target || !isRemovable(target)) return tabs as Tab[];
  return tabs.filter((t) => tabKey(t) !== key);
}

/**
 * Reorder any tab in the list. Out-of-range and no-op moves leave the order
 * unchanged.
 */
export function reorderTabs(tabs: readonly Tab[], fromIndex: number, toIndex: number): Tab[] {
  const from = Math.trunc(fromIndex);
  const to = Math.trunc(toIndex);
  if (from === to || from < 0 || from >= tabs.length || to < 0 || to >= tabs.length) {
    return tabs as Tab[];
  }
  const out = [...tabs];
  const [moved] = out.splice(from, 1);
  if (!moved) return tabs as Tab[]; // unreachable after bounds check; satisfies the type
  out.splice(to, 0, moved);
  return out;
}

/**
 * Resolve the active tab key against the tabs that actually exist. Returns
 * `desiredKey` when it names a present tab, else the FIRST tab in order — so
 * removing the active tab, or a stale key, lands on the leading tab rather than
 * a blank pane. `null`/absent desired also resolves to first (a fresh open).
 */
export function resolveActiveTabKey(
  tabs: readonly Tab[],
  desiredKey: string | null | undefined,
): string {
  if (desiredKey && tabs.some((t) => tabKey(t) === desiredKey)) return desiredKey;
  return firstTabKey(tabs);
}

/**
 * Validate a persisted tab. Obsolete Tasks and panel tabs are dropped on read.
 */
export function parseTab(value: unknown): Tab | null {
  if (!value || typeof value !== "object") return null;
  const v = value as {
    kind?: unknown;
    attachmentId?: unknown;
    filename?: unknown;
    contentType?: unknown;
  };
  if (v.kind === "chat") return { kind: "chat" };
  if (v.kind === "attachment") {
    if (typeof v.attachmentId !== "string" || v.attachmentId.length === 0) return null;
    if (typeof v.filename !== "string" || v.filename.length === 0) return null;
    if (typeof v.contentType !== "string") return null;
    return {
      kind: "attachment",
      attachmentId: v.attachmentId,
      filename: v.filename,
      contentType: v.contentType,
    };
  }
  return null;
}

/** Restore the saved tab order, adding Chat to partial or corrupt layouts. */
export function parseTabs(value: unknown): Tab[] {
  if (!Array.isArray(value)) return [...DEFAULT_TABS];
  const parsed = value.map(parseTab).filter((tab): tab is Tab => tab !== null);
  const first = value[0] as { kind?: unknown } | null | undefined;
  // An old leading surface must reopen to Chat even if a preview sat next to it.
  if (first?.kind === "tasks" || first?.kind === "panel") {
    return normalizeTabs([...DEFAULT_TABS, ...parsed]);
  }
  return normalizeTabs(parsed);
}

/** At the default order there are no attachment previews to persist. */
export function isDefaultTabs(tabs: readonly Tab[]): boolean {
  return tabs.length === 1 && tabs[0]?.kind === "chat";
}
