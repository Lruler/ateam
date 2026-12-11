import { describe, expect, it, vi } from "vitest";
import type { IPty } from "node-pty";
import { WorkbenchTerminal } from "./workbench-terminal.js";

function terminalFixture() {
  let onData: (value: string) => void = () => {};
  let onExit: (event: { exitCode: number }) => void = () => {};
  const dispose = vi.fn();
  const pty = {
    onData: vi.fn((handler: typeof onData) => {
      onData = handler;
      return { dispose };
    }),
    onExit: vi.fn((handler: typeof onExit) => {
      onExit = handler;
      return { dispose };
    }),
    pause: vi.fn(),
    resume: vi.fn(),
    kill: vi.fn(),
  };
  const send = vi.fn();
  const exited = vi.fn();
  const terminal = new WorkbenchTerminal("session", pty as unknown as IPty, send, exited);
  return {
    pty,
    send,
    exited,
    terminal,
    output: (data: string) => onData(data),
    exit: () => onExit({ exitCode: 0 }),
  };
}

describe("workbench terminal output", () => {
  it("waits for the renderer, preserves chunk order, and delivers exit after final output", () => {
    const { pty, send, exited, terminal, output, exit } = terminalFixture();
    output("hello");
    output("x".repeat(64 * 1024));
    expect(pty.pause).toHaveBeenCalledOnce();
    exit();
    expect(send).toHaveBeenCalledTimes(1);
    terminal.ack(42);
    expect(send).toHaveBeenCalledTimes(1);
    for (const sequence of [1, 2, 3]) terminal.ack(sequence);
    expect(send.mock.calls.map(([event]) => event.kind)).toEqual(["data", "data", "data", "exit"]);
    expect(exited).toHaveBeenCalledOnce();
  });

  it("stops a paused shell and never sends buffered output after close", () => {
    const { pty, send, exited, terminal, output, exit } = terminalFixture();
    output("first");
    output("x".repeat(64 * 1024));
    terminal.close();
    terminal.ack(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(pty.resume).toHaveBeenCalledOnce();
    expect(pty.kill).toHaveBeenCalledOnce();
    expect(exited).not.toHaveBeenCalled();
    exit();
    expect(exited).toHaveBeenCalledOnce();
  });
});
