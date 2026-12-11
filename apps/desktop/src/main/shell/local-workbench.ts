import { BrowserWindow, dialog, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import type { LocalWorkbenchFile } from "@silverhand/client";
import type { GuardedIpcRegistrar } from "../ipc/guarded-ipc.js";
import { PreviewFileTooLargeError, readPreviewFile } from "./preview-file.js";
import {
  listWorkbenchDirectory,
  resolveWorkbenchPath,
  resolveWorkbenchRoot,
  type WorkbenchRoot,
} from "./workbench-files.js";
import {
  loadTerminal,
  terminalEnvironment,
  terminalShell,
  WorkbenchTerminal,
} from "./workbench-terminal.js";

const terminalSize = z.tuple([z.number().int().min(2).max(500), z.number().int().min(1).max(300)]);
const terminalId = z.string().uuid();

interface FolderGrant {
  id: string;
  root: WorkbenchRoot;
  owner: WebContents;
  release: () => void;
}

interface TerminalSession {
  id: string;
  terminal: WorkbenchTerminal | null;
}

const replacedDocument = ({
  isMainFrame,
  isSameDocument,
}: {
  isMainFrame: boolean;
  isSameDocument: boolean;
}) => isMainFrame && !isSameDocument;

export function registerLocalWorkbenchIpc(ipc: GuardedIpcRegistrar): void {
  let folder: FolderGrant | null = null;
  let session: TerminalSession | null = null;
  let choosing = false;

  const requireFolder = (sender: WebContents, id: unknown) => {
    if (!folder || folder.id !== id || folder.owner !== sender)
      throw new Error("Workbench folder is closed");
    return folder;
  };
  const closeTerminal = () => {
    const current = session;
    session = null;
    current?.terminal?.close();
  };
  const currentTerminal = (sender: WebContents, id: unknown) =>
    folder?.owner === sender && session?.id === id ? session : null;

  ipc.handle("workbench:chooseFolder", async ({ sender }) => {
    if (choosing) return null;
    const window = BrowserWindow.fromWebContents(sender);
    if (!window) return null;
    choosing = true;
    let stale = false;
    const invalidate = () => {
      stale = true;
    };
    const navigate = (event: Parameters<typeof replacedDocument>[0]) => {
      if (replacedDocument(event)) invalidate();
    };
    sender.on("did-start-navigation", navigate);
    sender.once("destroyed", invalidate);
    sender.once("render-process-gone", invalidate);
    try {
      const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory"],
        defaultPath: folder?.owner === sender ? folder.root.path : undefined,
      });
      if (stale || result.canceled || !result.filePaths[0]) return null;
      const root = await resolveWorkbenchRoot(result.filePaths[0]);
      if (stale || sender.isDestroyed()) return null;
      if (
        folder?.owner === sender &&
        folder.root.path === root.path &&
        folder.root.dev === root.dev &&
        folder.root.ino === root.ino
      ) {
        return { id: folder.id, name: basename(root.path) || root.path, path: root.path };
      }

      folder?.release();
      const id = randomUUID();
      function release() {
        sender.off("did-start-navigation", onNavigation);
        sender.off("destroyed", release);
        sender.off("render-process-gone", release);
        if (folder?.id !== id) return;
        folder = null;
        closeTerminal();
      }
      function onNavigation(event: Parameters<typeof replacedDocument>[0]) {
        if (replacedDocument(event)) release();
      }
      folder = { id, root, owner: sender, release };
      sender.on("did-start-navigation", onNavigation);
      sender.once("destroyed", release);
      sender.once("render-process-gone", release);
      return { id, name: basename(root.path) || root.path, path: root.path };
    } finally {
      sender.off("did-start-navigation", navigate);
      sender.off("destroyed", invalidate);
      sender.off("render-process-gone", invalidate);
      choosing = false;
    }
  });

  ipc.on("workbench:releaseFolder", ({ sender }, id: unknown) => {
    if (folder?.owner === sender && folder.id === id) folder.release();
  });

  ipc.handle("workbench:listDirectory", async ({ sender }, id: unknown, path: unknown) => {
    const grant = requireFolder(sender, id);
    const resolved = await resolveWorkbenchPath(grant.root, path, true);
    const directory = await listWorkbenchDirectory(resolved.path);
    await resolved.verify();
    requireFolder(sender, id);
    return directory;
  });

  ipc.handle(
    "workbench:readFile",
    async ({ sender }, id: unknown, path: unknown): Promise<LocalWorkbenchFile> => {
      const grant = requireFolder(sender, id);
      const resolved = await resolveWorkbenchPath(grant.root, path);
      try {
        const bytes = await readPreviewFile(resolved.path, resolved);
        await resolved.verify();
        requireFolder(sender, id);
        return { kind: "bytes", bytes };
      } catch (error) {
        requireFolder(sender, id);
        if (error instanceof PreviewFileTooLargeError) return { kind: "size" };
        throw error;
      }
    },
  );

  ipc.handle(
    "workbench:terminalStart",
    async ({ sender }, folderId: unknown, rawId: unknown, cols: unknown, rows: unknown) => {
      const grant = requireFolder(sender, folderId);
      const id = terminalId.parse(rawId);
      const [width, height] = terminalSize.parse([cols, rows]);
      if (session) throw new Error("A terminal is already open");
      const pending: TerminalSession = { id, terminal: null };
      session = pending;
      try {
        const { spawn } = await loadTerminal();
        const cwd = await resolveWorkbenchPath(grant.root, "", true);
        if (session !== pending || requireFolder(sender, folderId) !== grant) return;
        const { file, args } = terminalShell();
        const pty = spawn(file, args, {
          cols: width,
          rows: height,
          cwd: cwd.path,
          name: "xterm-256color",
          env: terminalEnvironment(),
        });
        pending.terminal = new WorkbenchTerminal(
          id,
          pty,
          (event) => {
            if (!sender.isDestroyed()) sender.send("workbench:terminalEvent", event);
          },
          () => {
            if (session === pending) session = null;
          },
        );
      } catch (error) {
        if (session === pending) closeTerminal();
        throw error;
      }
    },
  );

  ipc.on("workbench:terminalWrite", ({ sender }, id: unknown, data: unknown) => {
    if (typeof data === "string" && data.length <= 64 * 1024)
      currentTerminal(sender, id)?.terminal?.write(data);
  });
  ipc.on("workbench:terminalResize", ({ sender }, id: unknown, cols: unknown, rows: unknown) => {
    const size = terminalSize.safeParse([cols, rows]);
    if (size.success) currentTerminal(sender, id)?.terminal?.resize(...size.data);
  });
  ipc.on("workbench:terminalAck", ({ sender }, id: unknown, sequence: unknown) => {
    if (typeof sequence === "number") currentTerminal(sender, id)?.terminal?.ack(sequence);
  });
  ipc.on("workbench:terminalClose", ({ sender }, id: unknown) => {
    const active = currentTerminal(sender, id);
    if (!active) return;
    if (active.terminal) {
      active.terminal.close();
    } else {
      session = null;
      sender.send("workbench:terminalEvent", { kind: "exit", id: active.id, exitCode: 0 });
    }
  });
}
