import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { registerTemporaryActions } from "../temporary-actions";
import type { GuardedIpcRegistrar } from "../ipc/guarded-ipc";

function harness() {
  const handlers = new Map<string, (event: { sender: WebContents }, ...args: unknown[]) => void>();
  const ipc = {
    on: (channel: string, cb: Parameters<typeof handlers.set>[1]) => handlers.set(channel, cb),
  } as unknown as GuardedIpcRegistrar;
  const start = registerTemporaryActions(ipc);
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: vi.fn(),
  }) as unknown as WebContents;
  const request = start(sender, () => true);
  const approval = request.update({
    kind: "script",
    id: "id",
    name: "check",
    state: "approval",
    detail: "{}",
  });
  return { handlers, sender, request, approval };
}
it("binds decisions to one prompt on the owning window and ignores stale replies", async () => {
  const { handlers, sender, request, approval } = harness();
  const decide = handlers.get("chat:decide")!;
  decide({ sender: {} as WebContents }, "id", true);
  decide({ sender }, "wrong", true);
  decide({ sender }, "id", false);
  decide({ sender }, "id", true);
  await expect(approval).resolves.toBe(false);
  request.close();
  expect((sender as unknown as EventEmitter).listenerCount("destroyed")).toBe(0);
});
it("rejects an open approval on clear and stops further work", async () => {
  const { handlers, sender, request, approval } = harness();
  handlers.get("chat:cancel")!({ sender });
  handlers.get("chat:decide")!({ sender }, "id", true);
  await expect(approval).resolves.toBe(false);
  expect(request.valid()).toBe(false);
  request.close();
});
