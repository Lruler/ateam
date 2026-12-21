import { useLayoutEffect, type RefObject } from "react";
import type { SidebarBrowserCommand } from "@ateam/shared";
import { modalScope } from "@/lib/modal-scope";
import { localPreviewOverlays } from "./local-preview-context";
type Bounds = Extract<SidebarBrowserCommand, { op: "mount" }>["bounds"];

export function useBrowserBounds(
  slot: RefObject<HTMLDivElement>,
  active: boolean,
  mount: (bounds: Bounds) => void,
) {
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !active) return;
    const sync = () => {
      const r = node.getBoundingClientRect();
      mount(
        document.hidden ||
          modalScope.blocked ||
          localPreviewOverlays.blocked ||
          !r.width ||
          !r.height
          ? null
          : {
              x: Math.max(0, Math.ceil(r.x)),
              y: Math.max(0, Math.ceil(r.y)),
              width: Math.floor(r.width),
              height: Math.floor(r.height),
            },
      );
    };
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    const modal = modalScope.subscribe(sync),
      overlay = localPreviewOverlays.subscribe(sync);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      observer.disconnect();
      modal();
      overlay();
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      document.removeEventListener("visibilitychange", sync);
      mount(null);
    };
  }, [slot, active, mount]);
}
