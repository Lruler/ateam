import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

interface Options {
  /** localStorage key the width is persisted under. */
  storageKey: string;
  /** Width used on first render (and when storage holds a bad value). */
  defaultWidth: number;
  min: number;
  max: number;
  /** Set for a column whose divider is on its leading edge. */
  edge?: "start" | "end";
  /** Optional CSS custom property (e.g. `--sidebar-width`) to mirror
   *  the width into. Set on `document.documentElement` so existing
   *  `var(--name)` styles in unrelated components stay reactive. */
  cssVar?: string;
}

export interface ResizableWidth {
  width: number;
  /** Attach to a 4px splitter element on the column's right edge. */
  startResize: (e: ReactPointerEvent<HTMLDivElement>) => void;
  resizeWithKeys: (e: KeyboardEvent) => void;
  isDragging: boolean;
}

/**
 * Persistent column width with a draggable splitter on the right edge.
 * The hook owns the localStorage round-trip and (optionally) mirrors
 * the width into a CSS custom property so existing `w-[var(--…)]`
 * call sites pick up the change without re-plumbing.
 *
 * Pointer capture keeps the drag attached to the thin splitter when the
 * cursor crosses another pane, including the embedded browser.
 */
export function useResizableWidth({
  storageKey,
  defaultWidth,
  min,
  max,
  edge = "end",
  cssVar,
}: Options): ResizableWidth {
  const readStored = (): number => {
    try {
      const raw = localStorage.getItem(storageKey);
      const n = raw !== null ? Number(raw) : NaN;
      if (Number.isFinite(n) && n >= min && n <= max) return n;
    } catch {
      /* private mode — fall through to default */
    }
    return defaultWidth;
  };
  const [width, setWidth] = useState<number>(readStored);
  const [loaded, setLoaded] = useState({ storageKey, defaultWidth });
  if (loaded.storageKey !== storageKey || loaded.defaultWidth !== defaultWidth) {
    setLoaded({ storageKey, defaultWidth });
    setWidth(readStored());
  }

  const widthRef = useRef(width);
  const frameRef = useRef<number | null>(null);
  const cleanupDrag = useRef<(() => void) | null>(null);

  const persistWidth = useCallback(
    (next: number): void => {
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        /* quota or private mode — in-memory is fine */
      }
    },
    [storageKey],
  );

  useLayoutEffect(() => {
    widthRef.current = width;
    if (!cssVar) return;
    document.documentElement.style.setProperty(cssVar, `${width}px`);
  }, [width, cssVar]);

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      cleanupDrag.current?.();
    };
  }, []);

  const scheduleCssWidth = useCallback(
    (next: number): void => {
      widthRef.current = next;

      if (!cssVar) {
        setWidth(next);
        return;
      }

      if (frameRef.current !== null) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        document.documentElement.style.setProperty(cssVar, `${widthRef.current}px`);
      });
    },
    [cssVar],
  );

  const flushCssWidth = useCallback((): void => {
    if (!cssVar) return;
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    document.documentElement.style.setProperty(cssVar, `${widthRef.current}px`);
  }, [cssVar]);

  const [dragging, setDragging] = useState(false);
  const direction = edge === "start" ? -1 : 1;
  const resizeWithKeys = useCallback(
    (e: KeyboardEvent) => {
      if (cleanupDrag.current) return;
      const step = e.shiftKey ? 40 : 10;
      let next: number;
      switch (e.key) {
        case "ArrowLeft":
          next = widthRef.current - step * direction;
          break;
        case "ArrowRight":
          next = widthRef.current + step * direction;
          break;
        case "Home":
          next = min;
          break;
        case "End":
          next = max;
          break;
        default:
          return;
      }
      e.preventDefault();
      next = Math.max(min, Math.min(max, next));
      widthRef.current = next;
      setWidth(next);
      persistWidth(next);
    },
    [direction, max, min, persistWidth],
  );

  const startResize = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || cleanupDrag.current) return;
      e.preventDefault();
      const { clientX, currentTarget, pointerId } = e;
      const origin = widthRef.current;
      const { style } = document.body;
      const { cursor, userSelect } = style;
      setDragging(true);

      const onMove = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        const dx = (ev.clientX - clientX) * direction;
        scheduleCssWidth(Math.max(min, Math.min(max, origin + dx)));
      };
      const finish = (): void => {
        cleanupDrag.current?.();
        flushCssWidth();
        const next = widthRef.current;
        setWidth(next);
        persistWidth(next);
        setDragging(false);
      };
      const onUp = (ev: PointerEvent): void => {
        if (ev.pointerId === pointerId) finish();
      };
      cleanupDrag.current = () => {
        cleanupDrag.current = null;
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        currentTarget.removeEventListener("lostpointercapture", onUp);
        window.removeEventListener("blur", finish);
        if (currentTarget.hasPointerCapture(pointerId))
          currentTarget.releasePointerCapture(pointerId);
        style.cursor = cursor;
        style.userSelect = userSelect;
      };

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
      currentTarget.addEventListener("lostpointercapture", onUp);
      currentTarget.setPointerCapture(pointerId);
      window.addEventListener("blur", finish);
      style.cursor = "col-resize";
      style.userSelect = "none";
    },
    [direction, flushCssWidth, max, min, persistWidth, scheduleCssWidth],
  );

  return { width, startResize, resizeWithKeys, isDragging: dragging };
}
