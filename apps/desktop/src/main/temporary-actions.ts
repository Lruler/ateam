import type { WebContents } from "electron";
import type { TemporaryAction } from "@ateam/shared";
import type { GuardedIpcRegistrar } from "./ipc/guarded-ipc.js";

// The desktop has one volatile home session per window. Several members can
// run concurrently, but only the user's chosen main agent can invoke tools.
export function registerTemporaryActions(ipc: GuardedIpcRegistrar) {
  const pending = new Map<string, { sender: WebContents; finish: (ok: boolean) => void }>();
  const requests = new Map<AbortController, WebContents>();
  ipc.on("chat:decide", ({ sender }, id: string, allow: boolean) => {
    const action = pending.get(id);
    if (action?.sender === sender) action.finish(allow === true);
  });
  ipc.on("chat:cancel", ({ sender }) => {
    for (const [controller, owner] of requests) if (sender === owner) controller.abort();
  });
  return (sender: WebContents, current: () => boolean) => {
    const controller = new AbortController();
    const { signal } = controller;
    requests.set(controller, sender);
    const abort = () => controller.abort();
    const valid = () => !signal.aborted && !sender.isDestroyed() && current();
    const interval = setInterval(() => {
      if (!valid()) abort();
    }, 500);
    sender.once("destroyed", abort);
    sender.once("did-navigate", abort);
    return {
      valid,
      signal,
      async update(action: TemporaryAction) {
        if (!valid()) throw new Error("Session closed");
        if (action.state !== "approval") {
          sender.send("chat:action", action);
          return true;
        }
        return new Promise<boolean>((resolve) => {
          const finish = (allow: boolean) => {
            pending.delete(action.id);
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            resolve(allow && valid());
          };
          const cancel = () => finish(false);
          const timer = setTimeout(cancel, 5 * 60_000);
          pending.set(action.id, { sender, finish });
          signal.addEventListener("abort", cancel, { once: true });
          sender.send("chat:action", action);
        });
      },
      close() {
        clearInterval(interval);
        sender.removeListener("destroyed", abort);
        sender.removeListener("did-navigate", abort);
        requests.delete(controller);
        abort();
      },
    };
  };
}
