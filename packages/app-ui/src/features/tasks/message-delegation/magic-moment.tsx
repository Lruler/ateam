import "./lead-request.css";

export function MagicMark() {
  return <span aria-hidden className="ateam-magic-mark" />;
}

export function playMagicMoment(anchor: HTMLElement, kind: "meteor" | "finish"): void {
  if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const moment = document.createElement("span");
  moment.setAttribute("aria-hidden", "true");
  moment.className = "ateam-magic-feedback";
  moment.dataset.effect = kind;
  moment.append(
    document.createElement("i"),
    document.createElement("i"),
    document.createElement("i"),
  );
  anchor.querySelector(":scope > .ateam-magic-feedback")?.remove();
  anchor.append(moment);
  setTimeout(() => moment.remove(), 750);
}

/** A confirmed status update lights the frontmost task surface once. */
export function playTaskFinish(taskId: string): void {
  if (
    typeof window === "undefined" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  // The optimistic update can move the row into another group before the
  // server confirms it. Find the destination after React paints the new list.
  window.requestAnimationFrame(() => {
    const detail = Array.from(document.querySelectorAll<HTMLElement>("[data-task-finish]")).find(
      (element) => element.dataset.taskFinish === taskId && isInView(element),
    );
    const row = Array.from(
      document.querySelectorAll<HTMLElement>("[data-task-row][data-task-id]"),
    ).find((element) => element.dataset.taskId === taskId && element.getClientRects().length > 0);
    const currentStatus = detail?.dataset.taskFinishStatus ?? row?.dataset.taskRowStatusValue;
    if (currentStatus && currentStatus !== "done") return;
    const overview = Array.from(
      document.querySelectorAll<HTMLElement>("[data-task-progress-spark]"),
    ).find(isInView);
    const rowAnchor =
      row && isInView(row)
        ? (row.querySelector<HTMLElement>("[data-task-row-spark]") ?? row)
        : null;
    const anchor = detail ?? rowAnchor ?? overview;
    if (anchor) playMagicMoment(anchor, "finish");
  });
}

function isInView(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  const scroller = element.closest("[data-scroll-root]")?.getBoundingClientRect();
  const lanes = element
    .closest('[data-task-view="board"] [data-task-lanes]')
    ?.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.top < Math.min(scroller?.bottom ?? Infinity, window.innerHeight) &&
    rect.bottom > Math.max(scroller?.top ?? 0, 0) &&
    rect.left < Math.min(lanes?.right ?? Infinity, window.innerWidth) &&
    rect.right > Math.max(lanes?.left ?? 0, 0)
  );
}

/** Render after a confirmed operation or state transition. */
export function MagicMoment({ kind }: { kind: "meteor" | "finish" }) {
  return (
    <span aria-hidden className="ateam-magic-feedback" data-effect={kind}>
      <i />
      <i />
      <i />
    </span>
  );
}
