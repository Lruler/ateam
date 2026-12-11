import { userInfo } from "node:os";
import type { IPty } from "node-pty";
import type { LocalTerminalEvent } from "@silverhand/client";

const OUTPUT_CHUNK = 32 * 1024;
const OUTPUT_PAUSE = 2 * OUTPUT_CHUNK;

export async function loadTerminal() {
  return import("node-pty");
}

export function terminalShell(): { file: string; args: string[] } {
  if (process.platform === "win32") {
    return { file: process.env.ComSpec || "cmd.exe", args: [] };
  }
  return { file: userInfo().shell || "/bin/sh", args: ["-l"] };
}

export function terminalEnvironment(): NodeJS.ProcessEnv {
  // The interactive shell inherits the user's environment. Ateam's bootstrap
  // variables and Electron/Node loader configuration belong to its own process.
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:SILVERHAND_|ELECTRON_|NODE_OPTIONS$)/i.test(name),
    ),
  );
}

export class WorkbenchTerminal {
  private output = "";
  private paused = false;
  private waiting: number | null = null;
  private sequence = 0;
  private exitCode: number | null = null;
  private closed = false;
  private stopping = false;
  private killTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly dataSubscription;
  private readonly exitSubscription;

  constructor(
    readonly id: string,
    private readonly pty: IPty,
    private readonly emit: (event: LocalTerminalEvent) => void,
    private readonly exited: () => void,
  ) {
    this.dataSubscription = pty.onData((data) => {
      this.output += data;
      if (this.output.length >= OUTPUT_PAUSE && !this.paused) {
        pty.pause();
        this.paused = true;
      }
      this.flush();
    });
    this.exitSubscription = pty.onExit(({ exitCode }) => {
      this.exitCode = exitCode;
      this.flush();
    });
  }

  write(data: string): void {
    if (!this.stopping && this.exitCode === null) this.pty.write(data);
  }

  resize(cols: number, rows: number): void {
    if (this.stopping || this.exitCode !== null) return;
    try {
      this.pty.resize(cols, rows);
    } catch {
      // The kernel can close the descriptor before onExit reaches JavaScript.
    }
  }

  ack(sequence: number): void {
    if (sequence !== this.waiting) return;
    this.waiting = null;
    this.flush();
  }

  close(): void {
    if (this.closed || this.stopping) return;
    this.stopping = true;
    this.output = "";
    this.waiting = null;
    this.dataSubscription.dispose();
    if (this.paused) this.pty.resume();
    if (this.exitCode !== null) {
      this.flush();
      return;
    }
    this.pty.kill();
    this.killTimer = setTimeout(() => {
      if (this.exitCode === null) this.pty.kill("SIGKILL");
    }, 1_500);
    this.killTimer.unref();
  }

  private dispose(): void {
    this.closed = true;
    this.output = "";
    clearTimeout(this.killTimer);
    this.dataSubscription.dispose();
    this.exitSubscription.dispose();
  }

  private flush(): void {
    if (this.closed || this.waiting !== null) return;
    if (this.output.length) {
      let length = Math.min(this.output.length, OUTPUT_CHUNK);
      const last = this.output.charCodeAt(length - 1);
      if (length < this.output.length && last >= 0xd800 && last <= 0xdbff) length -= 1;
      const data = this.output.slice(0, length);
      this.output = this.output.slice(length);
      this.waiting = ++this.sequence;
      this.emit({ kind: "data", id: this.id, sequence: this.sequence, data });
    } else if (this.exitCode !== null) {
      this.emit({ kind: "exit", id: this.id, exitCode: this.exitCode });
      this.dispose();
      this.exited();
    } else if (this.paused) {
      this.paused = false;
      this.pty.resume();
    }
  }
}
