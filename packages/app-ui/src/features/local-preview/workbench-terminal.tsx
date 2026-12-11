import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./workbench-terminal.css";
import type { LocalWorkbenchCapability, LocalWorkbenchFolder } from "@silverhand/client";
import { Button } from "@/components/ui/button";
import { CloseIcon, PlusIcon, TerminalIcon } from "@/icons";
import { t } from "@/lib/i18n";
import { workbenchIconButton } from "./workbench-files";

type Status =
  | "initial"
  | "idle"
  | "starting"
  | "running"
  | "stopping"
  | "failed"
  | { exitCode: number };

function terminalTheme(node: HTMLElement): ITheme {
  const style = getComputedStyle(node);
  return {
    background: style.backgroundColor,
    foreground: style.color,
    cursor: "#a7c5fa",
    cursorAccent: style.backgroundColor,
    selectionBackground: "#425376",
    black: "#181b22",
    red: "#ed828c",
    green: "#a5cf98",
    yellow: "#ead191",
    blue: "#9ab8ed",
    magenta: "#cea9e6",
    cyan: "#9ccdc9",
    white: "#d9e0eb",
    brightBlack: "#858fa3",
    brightRed: "#f29ba4",
    brightGreen: "#b7e1aa",
    brightYellow: "#fae2a6",
    brightBlue: "#adc9f7",
    brightMagenta: "#e1c0f6",
    brightCyan: "#b0dfdb",
    brightWhite: "#eef2f8",
  };
}

export default function WorkbenchTerminalPane({
  capability,
  folder,
  visible,
}: {
  capability: LocalWorkbenchCapability;
  folder: LocalWorkbenchFolder;
  visible: boolean;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const session = useRef<string | null>(null);
  const stopping = useRef(false);
  const fit = useRef<FitAddon | null>(null);
  const [status, setStatus] = useState<Status>("initial");

  useEffect(() => {
    const node = outer.current;
    if (!node) return;
    const view = new Terminal({
      theme: terminalTheme(node),
      cursorBlink: false,
      cursorStyle: "bar",
      cursorWidth: 2,
      fontFamily: getComputedStyle(node).fontFamily,
      fontSize: 14,
      lineHeight: 1.15,
      allowTransparency: false,
      scrollback: 3000,
      minimumContrastRatio: 4.5,
      disableStdin: true,
      linkHandler: { activate: () => {} },
    });
    const fitAddon = new FitAddon();
    view.loadAddon(fitAddon);
    view.open(node);
    terminal.current = view;
    fit.current = fitAddon;
    const clipboard = view.parser.registerOscHandler(52, () => true);
    const input = view.onData((data) => {
      const id = session.current;
      if (!id) return;
      const limit = 32 * 1024;
      let offset = 0;
      while (offset < data.length) {
        let next = Math.min(data.length, offset + limit);
        const last = data.charCodeAt(next - 1);
        if (next < data.length && last >= 0xd800 && last <= 0xdbff) next -= 1;
        capability.writeTerminal(id, data.slice(offset, next));
        offset = next;
      }
    });
    const resize = view.onResize(({ cols, rows }) => {
      if (session.current)
        capability.resizeTerminal(session.current, Math.min(500, cols), Math.min(300, rows));
    });
    const stopEvents = capability.onTerminalEvent((event) => {
      if (event.id !== session.current) return;
      if (event.kind === "data") {
        view.write(event.data, () => capability.ackTerminal(event.id, event.sequence));
      } else {
        session.current = null;
        view.options.disableStdin = true;
        setStatus(stopping.current ? "idle" : { exitCode: event.exitCode });
        stopping.current = false;
      }
    });
    const layout = new ResizeObserver(() => {
      if (node.clientWidth && node.clientHeight) fitAddon.fit();
    });
    layout.observe(node);
    return () => {
      if (session.current) capability.closeTerminal(session.current);
      session.current = null;
      terminal.current = null;
      fit.current = null;
      layout.disconnect();
      input.dispose();
      resize.dispose();
      clipboard.dispose();
      stopEvents();
      view.dispose();
    };
  }, [capability]);

  const start = useCallback(async () => {
    const view = terminal.current;
    if (!view || session.current) return;
    const id = crypto.randomUUID();
    session.current = id;
    stopping.current = false;
    setStatus("starting");
    view.reset();
    fit.current?.fit();
    try {
      await capability.startTerminal(
        folder.id,
        id,
        Math.min(500, Math.max(2, view.cols)),
        Math.min(300, Math.max(1, view.rows)),
      );
      if (session.current !== id || stopping.current) return;
      view.options.disableStdin = false;
      setStatus("running");
      if (view.element?.getClientRects().length) view.focus();
    } catch {
      if (session.current !== id) return;
      session.current = null;
      setStatus("failed");
    }
  }, [capability, folder.id]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      fit.current?.fit();
      // Selecting the tab starts the shell once in the folder the user chose.
      // Returning to an explicitly stopped or exited shell leaves it stopped.
      if (status === "initial") void start();
    });
    return () => cancelAnimationFrame(frame);
  }, [start, status, visible]);

  const stop = () => {
    if (!session.current) return;
    stopping.current = true;
    if (terminal.current) terminal.current.options.disableStdin = true;
    setStatus("stopping");
    capability.closeTerminal(session.current);
  };
  const active = status === "running" || status === "starting" || status === "stopping";

  return (
    <div
      data-workbench-terminal-surface
      data-workbench-terminal-state={typeof status === "object" ? "exited" : status}
      className="m-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-(--control-radius) border"
    >
      <div
        data-workbench-terminal-heading
        className="flex h-8 shrink-0 items-center gap-2 border-b px-2.5 text-xs text-text-secondary"
      >
        <TerminalIcon className="size-3.5 shrink-0" />
        <span title={folder.path} className="min-w-0 flex-1 truncate font-medium">
          {folder.name}
        </span>
        {active ? (
          <button
            type="button"
            className={workbenchIconButton}
            aria-label={t("messages.workbenchStopTerminal")}
            title={t("messages.workbenchStopTerminal")}
            onClick={stop}
            disabled={status === "stopping"}
          >
            <CloseIcon className="size-3.5" />
          </button>
        ) : status !== "initial" ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 shrink-0 px-2 text-xs"
            onClick={() => void start()}
          >
            <PlusIcon className="size-3.5" /> {t("messages.workbenchStartTerminal")}
          </Button>
        ) : null}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={outer}
          data-workbench-terminal
          className="absolute inset-0 overflow-hidden px-3.5 py-2.5"
          aria-label={t("messages.workbenchTerminal")}
        />
      </div>
      {(typeof status === "object" ||
        status === "failed" ||
        status === "starting" ||
        status === "stopping") && (
        <p
          role={status === "failed" ? "alert" : "status"}
          className="border-t border-border-subtle px-3 py-2 text-xs text-text-secondary"
        >
          {status === "failed"
            ? t("messages.workbenchTerminalFailed")
            : status === "starting"
              ? t("messages.loading")
              : status === "stopping"
                ? t("messages.workbenchTerminalStopping")
                : t("messages.workbenchTerminalExited", { code: status.exitCode })}
        </p>
      )}
    </div>
  );
}
