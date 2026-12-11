import { expect, it, vi } from "vitest";
import type { LogicalSend } from "@/features/channels/logical-send";
import { registerElementSender, sendElementMessage } from "./element-message-composer";

vi.mock("@/features/session/current-user", () => ({ getCurrentUserId: () => "user" }));

it("reuses the logical send after an editor closes and an acknowledgement is lost", async () => {
  const observed: string[] = [];
  const register = () =>
    registerElementSender("chat", async (_prompt, _appendix, attempt: LogicalSend) => {
      observed.push(attempt.id);
      if (observed.length === 1) throw new Error("Lost response");
    });
  const unmount = register();
  const first = sendElementMessage("chat", "doc", "change text", "context");
  unmount();
  await expect(first).rejects.toThrow("Lost response");

  const remount = register();
  try {
    await sendElementMessage("chat", "doc", "change text", "context");
    await sendElementMessage("chat", "doc", "change text", "context");
    expect(observed[0]).toBe(observed[1]);
    expect(observed[2]).not.toBe(observed[1]);
  } finally {
    remount();
  }
});
