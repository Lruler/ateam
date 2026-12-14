import {
  startTransition,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { motion, useReducedMotion } from "motion/react";
import { PANE_BG } from "./pane-chrome";
import { clampRatio, splitPaneBounds } from "./split-pane-width";
import { SplitterTrack } from "./splitter-track";

interface SplitPaneProps {
  left: ReactNode;
  right?: ReactNode | null;
  /** Hide the secondary pane while retaining its content and local state. */
  rightOpen?: boolean;
  /** Give the secondary pane the full width, keeping both panes mounted. */
  stacked?: boolean;
  /** Initial ratio of the left pane (0..1). Default 0.5. */
  defaultRatio?: number;
  /** localStorage key for persisting the user's drag position. */
  storageKey?: string;
  /** Bounds in absolute ratio. */
  minRatio?: number;
  maxRatio?: number;
  /** Preferred minimum pane widths in pixels, excluding the splitter gap. */
  minLeftWidth?: number;
  minRightWidth?: number;
  resizeLabel?: string;
}

/** Width transition duration. Kept in sync with the CSS `transition`
 *  string on the left pane below. Two-stage mount uses it to time when
 *  the heavy `right` content lands. */
const TRANSITION_MS = 180;
const TRANSITION_CSS = "180ms cubic-bezier(0.4, 0, 0.2, 1)";

/**
 * Vertical split pane (two panes side-by-side, draggable divider).
 *
 * Open / close is two-stage to avoid jank when the right side is heavy
 * (e.g. opening a thread mounts a fresh ChannelView that fires 4+ react
 * queries on mount): the shell mounts first and the width animates,
 * then — after the width transition completes — the actual `right`
 * content mounts into the now-stable pane. Closing is the mirror: drop
 * heavy content first, animate the left pane back, then unmount shell.
 *
 * Width is driven by a single CSS custom property `--split-left-width`
 * that we write directly via `setProperty` — we deliberately do NOT
 * keep it in React `style` props, because re-renders would clobber
 * mid-transition values and prevent the CSS transition from firing at
 * all. The initial value is seeded via `useLayoutEffect` so first
 * paint is correct without any visible jump.
 *
 * Drag pathway: pointer move drives the same CSS variable via rAF +
 * `setProperty`. A dedicated CSS property suppresses the width transition
 * during drag so the divider tracks the cursor 1:1.
 */
export function SplitPane({
  left,
  right,
  rightOpen,
  stacked = false,
  defaultRatio = 0.5,
  storageKey,
  minRatio = 0.25,
  maxRatio = 0.75,
  minLeftWidth = 0,
  minRightWidth = 0,
  resizeLabel,
}: SplitPaneProps): JSX.Element {
  const reducedMotion = useReducedMotion();
  const animate = !reducedMotion && !stacked;
  const transitionMs = animate ? TRANSITION_MS : 0;
  const widthTransition = animate ? `width ${TRANSITION_CSS}` : "none";
  const animateEntrance = useRef(false);
  useEffect(() => {
    animateEntrance.current = true;
  }, []);

  const containerRef = useRef<HTMLDivElement>(null);
  const leftPaneRef = useRef<HTMLDivElement>(null);
  const leftPaneId = useId();
  const dividerRef = useRef<HTMLDivElement>(null);
  const keepRightMounted = rightOpen !== undefined && right != null;
  const hasRight = right != null && rightOpen !== false;

  const [initialRatio] = useState(() => {
    if (!storageKey) return defaultRatio;
    try {
      const v = localStorage.getItem(storageKey);
      const n = v !== null ? Number(v) : NaN;
      if (Number.isFinite(n) && n >= minRatio && n <= maxRatio) return n;
    } catch {
      /* ignore */
    }
    return defaultRatio;
  });

  const ratioRef = useRef(initialRatio);
  const dragFrameRef = useRef<number | null>(null);
  const drag = useRef<{
    pointerId: number;
    x: number;
    width: number;
    cursor: string;
    userSelect: string;
  } | null>(null);

  // Lagging visibility state. `shellOpen` controls whether the divider
  // and right-pane wrapper are mounted; `contentMounted` controls
  // whether the actual `right` payload is rendered inside that wrapper.
  // Initial mount with hasRight=true skips the animation so first paint
  // doesn't slide in from nothing.
  const [shellOpen, setShellOpen] = useState(hasRight);
  const [contentMounted, setContentMounted] = useState(hasRight);
  const hasPresentedRight = useRef(hasRight);
  useLayoutEffect(() => {
    if (contentMounted) hasPresentedRight.current = true;
  }, [contentMounted]);
  const retainRight = keepRightMounted && hasPresentedRight.current;

  const openRafRef = useRef<number | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearOpenScheduled = useCallback(() => {
    if (openRafRef.current !== null) {
      cancelAnimationFrame(openRafRef.current);
      openRafRef.current = null;
    }
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const clearCloseScheduled = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const setLeftWidthVar = useCallback((value: string) => {
    containerRef.current?.style.setProperty("--split-left-width", value);
  }, []);

  const metrics = useCallback(() => {
    const container = containerRef.current;
    if (!container) return null;
    const style = getComputedStyle(container);
    const gap = parseFloat(style.columnGap) || 0;
    const width = container.getBoundingClientRect().width - gap;
    if (width <= 0) return null;
    return {
      width,
      direction: style.direction === "rtl" ? -1 : 1,
      ...splitPaneBounds(width, minRatio, maxRatio, minLeftWidth, minRightWidth),
    };
  }, [minRatio, maxRatio, minLeftWidth, minRightWidth]);

  const applyRatio = useCallback(
    (value: number) => {
      const bounds = metrics();
      if (!bounds) return;
      const ratio = clampRatio(value, bounds.min, bounds.max);
      setLeftWidthVar(`${ratio * bounds.width}px`);
      dividerRef.current?.setAttribute("aria-valuemin", String(Math.round(bounds.min * 100)));
      dividerRef.current?.setAttribute("aria-valuemax", String(Math.round(bounds.max * 100)));
      dividerRef.current?.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    },
    [metrics, setLeftWidthVar],
  );

  // Seed the CSS variable before first paint. useLayoutEffect runs
  // synchronously between commit and paint, so the very first frame
  // already has the right width — no inline style on the container,
  // which means React re-renders cannot clobber animated values.
  useLayoutEffect(() => {
    if (hasRight && !stacked) applyRatio(ratioRef.current);
    else setLeftWidthVar("100%");
    // Intentional: this runs once at mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || stacked || !shellOpen || !hasRight) return;
    const observer = new ResizeObserver(() => {
      if (openRafRef.current === null) applyRatio(ratioRef.current);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [applyRatio, hasRight, shellOpen, stacked]);

  // Drive shell / content mount lifecycle from `hasRight`.
  // First render's states already match `hasRight`, so this effect
  // only does work on real transitions (skipped on initial mount).
  const prevHasRightRef = useRef(hasRight);
  useEffect(() => {
    if (prevHasRightRef.current === hasRight) return;
    prevHasRightRef.current = hasRight;

    if (hasRight) {
      // OPEN: at this point shellOpen/contentMounted are false from
      // the previous close. The current DOM `--split-left-width` is
      // already '100%' (close path set it). Mount the shell, then on
      // the next frame flip the width — that gap is what lets the CSS
      // transition pick up the change instead of folding both
      // mutations into a single commit.
      clearCloseScheduled();
      setShellOpen(true);

      clearOpenScheduled();
      openRafRef.current = requestAnimationFrame(() => {
        openRafRef.current = null;
        applyRatio(ratioRef.current);
        openTimerRef.current = window.setTimeout(() => {
          openTimerRef.current = null;
          // `startTransition` lets React interrupt the heavy
          // ChannelView mount if the user keeps interacting, so the
          // splitter remains responsive even mid-mount.
          startTransition(() => {
            setContentMounted(true);
          });
        }, transitionMs);
      });
      return;
    }

    // CLOSE: unmount the heavy payload immediately so the main thread
    // is free to animate, flip the width target back to 100% so the
    // CSS transition fires, then unmount the shell after the
    // animation completes.
    clearOpenScheduled();
    setContentMounted(false);
    setLeftWidthVar("100%");

    clearCloseScheduled();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setShellOpen(false);
    }, transitionMs);
  }, [
    hasRight,
    applyRatio,
    clearOpenScheduled,
    clearCloseScheduled,
    setLeftWidthVar,
    transitionMs,
  ]);

  const stopDrag = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (dragFrameRef.current !== null) {
      cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = null;
    }
    dividerRef.current?.removeAttribute("data-active");
    leftPaneRef.current?.style.removeProperty("--split-drag-transition");
    document.body.style.cursor = current.cursor;
    document.body.style.userSelect = current.userSelect;
  }, []);

  useLayoutEffect(() => {
    if (!hasRight || stacked) stopDrag();
  }, [hasRight, stacked, stopDrag]);

  // Cleanup pending timers + drag styles on unmount.
  useEffect(() => {
    return () => {
      clearOpenScheduled();
      clearCloseScheduled();
      stopDrag();
    };
  }, [clearOpenScheduled, clearCloseScheduled, stopDrag]);

  const persistRatio = useCallback(
    (next: number): void => {
      if (!storageKey) return;
      try {
        localStorage.setItem(storageKey, String(next));
      } catch {
        /* quota or private mode — fall back to in-memory */
      }
    },
    [storageKey],
  );

  const scheduleRatio = useCallback(
    (next: number): void => {
      ratioRef.current = next;
      if (dragFrameRef.current !== null) return;
      dragFrameRef.current = requestAnimationFrame(() => {
        dragFrameRef.current = null;
        applyRatio(ratioRef.current);
      });
    },
    [applyRatio],
  );

  const flushRatio = useCallback((): void => {
    if (dragFrameRef.current !== null) {
      cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = null;
    }
    applyRatio(ratioRef.current);
  }, [applyRatio]);

  const onPointerDown = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const width = leftPaneRef.current?.getBoundingClientRect().width;
    if (!width || e.button !== 0 || drag.current) return;
    drag.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      width,
      cursor: document.body.style.cursor,
      userSelect: document.body.style.userSelect,
    };
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    dividerRef.current?.setAttribute("data-active", "true");
    // Suppress the width transition for the duration of the drag so
    // the pane tracks the cursor 1:1 instead of trailing behind.
    leftPaneRef.current?.style.setProperty("--split-drag-transition", "none");
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, []);

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const current = drag.current;
      if (current?.pointerId !== e.pointerId) return;
      const bounds = metrics();
      if (!bounds) return;
      const next = (current.width + (e.clientX - current.x) * bounds.direction) / bounds.width;
      scheduleRatio(clampRatio(next, bounds.min, bounds.max));
    },
    [metrics, scheduleRatio],
  );

  const onPointerUp = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (drag.current?.pointerId !== e.pointerId) return;
      flushRatio();
      persistRatio(ratioRef.current);
      stopDrag();
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    },
    [flushRatio, persistRatio, stopDrag],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const bounds = metrics();
      if (!bounds || drag.current) return;
      let ratio = clampRatio(ratioRef.current, bounds.min, bounds.max);
      switch (e.key) {
        case "Home":
          ratio = bounds.min;
          break;
        case "End":
          ratio = bounds.max;
          break;
        case "ArrowLeft":
        case "ArrowRight":
          ratio += ((e.key === "ArrowLeft" ? -1 : 1) * bounds.direction * 24) / bounds.width;
          break;
        default:
          return;
      }
      e.preventDefault();
      ratioRef.current = clampRatio(ratio, bounds.min, bounds.max);
      flushRatio();
      persistRatio(ratioRef.current);
    },
    [flushRatio, metrics, persistRatio],
  );

  return (
    <div
      ref={containerRef}
      className="flex h-full min-w-0 flex-1 overflow-hidden"
      // The gutter between left | right is `--pane-gap`, same token the
      // section sheet uses between sidebar | page — so the two seams a user
      // sees side by side (sidebar↔conversation via VerticalSplitter, and
      // conversation↔thread here) are always the SAME width. Without this the
      // divider was a bare 4px flex item flush against both panes: an 8px
      // gutter on the left, a 4px lane in the middle (#task:1965 residual,
      // #task:1971). The divider straddles the gap with a negative margin
      // (see below), so the VISIBLE distance stays exactly `--pane-gap`.
      style={{ gap: "var(--pane-gap)" }}
    >
      <div
        ref={leftPaneRef}
        id={leftPaneId}
        // `contain: layout paint` isolates the left pane's layout from
        // the right pane's reconciliation, so opening a thread doesn't
        // ripple a reflow through the message list.
        style={{
          width: stacked ? "100%" : "var(--split-left-width, 100%)",
          transition: `var(--split-drag-transition, ${widthTransition})`,
          contain: "layout paint",
        }}
        className={`${stacked && hasRight && contentMounted ? "hidden" : "flex"} h-full min-w-0 overflow-hidden`}
      >
        {left}
      </div>
      {shellOpen || retainRight ? (
        <>
          {shellOpen && !stacked && (
            <SplitterTrack
              ref={dividerRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onLostPointerCapture={onPointerUp}
              onKeyDown={onKeyDown}
              label={resizeLabel}
              controls={leftPaneId}
            />
          )}
          <motion.div
            initial={animateEntrance.current && animate ? { opacity: 0, x: 8 } : false}
            animate={{ opacity: hasRight ? 1 : 0, x: hasRight || !animate ? 0 : 8 }}
            transition={{ duration: animate ? 0.15 : 0, ease: "easeOut" }}
            // The shell remains painted while the content mounts/unmounts.
            // Share panel geometry so its background cannot square off the child.
            data-pane-clip="side"
            ref={(node) => {
              node?.toggleAttribute("inert", !hasRight);
            }}
            aria-hidden={!hasRight || undefined}
            style={{ contain: "layout paint", background: PANE_BG }}
            className={(shellOpen ? "flex" : "hidden") + " h-full min-w-0 flex-1 overflow-hidden"}
          >
            {contentMounted || retainRight ? (
              <motion.div
                className="flex h-full min-h-0 min-w-0 flex-1"
                initial={animateEntrance.current && animate ? { opacity: 0 } : false}
                animate={{ opacity: 1 }}
                transition={{ duration: animate ? 0.06 : 0, ease: "easeOut" }}
              >
                {right}
              </motion.div>
            ) : null}
          </motion.div>
        </>
      ) : null}
    </div>
  );
}
