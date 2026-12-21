import { BrowserWindow, dialog, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import type { LocalWorkbenchFile } from "@ateam/client";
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
import { registerProjectWorkbench, type ProjectWorkbenchDeps } from "./project-workbench.js";

const terminalSize = z.tuple([z.number().int().min(2).max(500), z.number().int().min(1).max(300)]);
const terminalId = z.string().uuid();

interface FolderGrant {
  id: string;
  root: WorkbenchRoot;
  authorization?: { project: string; key: string; validate(): Promise<void> };
  session?: { id: string; terminal?: WorkbenchTerminal };
  validating?: Promise<void>;
  checkedAt: number;
}

export function registerLocalWorkbenchIpc(ipc: GuardedIpcRegistrar, deps: ProjectWorkbenchDeps) {
  const grants = new Map<string, FolderGrant>();
  let owner: WebContents | null = null;
  let generation = 0;
  let choosing = false;

  const release = (grant: FolderGrant) => {
    if (!grants.delete(grant.id)) return;
    grant.session?.terminal?.close();
    if (owner && !owner.isDestroyed()) owner.send("workbench:folderReleased", grant.id);
  };
  function releaseProject(project: string) {
    for (const grant of grants.values())
      if (grant.authorization?.project === project) release(grant);
  }
  const navigate = ({
    isMainFrame,
    isSameDocument,
  }: {
    isMainFrame: boolean;
    isSameDocument: boolean;
  }) => {
    if (isMainFrame && !isSameDocument) reset();
  };
  function reset() {
    generation++;
    owner?.off("did-start-navigation", navigate);
    owner?.off("destroyed", reset);
    owner?.off("render-process-gone", reset);
    for (const grant of grants.values()) release(grant);
    owner = null;
    clearChoices();
  }

  // Guarded IPC accepts only the main window's top frame. A new document
  // or login invalidates every in-flight picker, grant and shell together.
  const watch = (sender: WebContents) => {
    const scope = deps.scope();
    if (sender !== owner) {
      reset();
      owner = sender;
      sender.on("did-start-navigation", navigate);
      sender.once("destroyed", reset);
      sender.once("render-process-gone", reset);
    }
    const started = generation;
    return () =>
      started === generation && sender === owner && !sender.isDestroyed() && scope === deps.scope();
  };
  const grantFolder = (
    sender: WebContents,
    root: WorkbenchRoot,
    authorization?: FolderGrant["authorization"],
  ) => {
    if (sender !== owner || sender.isDestroyed()) throw new Error("Workbench folder is closed");
    const existing = [...grants.values()].find(
      (item) => item.authorization?.key === authorization?.key && item.root.path === root.path,
    );
    const name = basename(root.path) || root.path;
    if (existing) {
      if (existing.root.dev === root.dev && existing.root.ino === root.ino)
        return { id: existing.id, name, path: root.path };
      release(existing);
    }
    const id = randomUUID();
    grants.set(id, { id, root, authorization, checkedAt: 0 });
    return { id, name, path: root.path };
  };
  const clearChoices = registerProjectWorkbench(ipc, deps, {
    watch,
    grant: grantFolder,
    release: releaseProject,
  });

  const requireFolder = (sender: WebContents, id: unknown) => {
    const grant = typeof id === "string" ? grants.get(id) : null;
    if (!grant || sender !== owner) throw new Error("Workbench folder is closed");
    return grant;
  };
  async function verify(grant: FolderGrant) {
    if (!grant.authorization) return;
    if (!grant.validating) {
      grant.validating = grant.authorization
        .validate()
        .then(() => {
          grant.checkedAt = Date.now();
        })
        .catch((error) => {
          release(grant);
          throw error;
        })
        .finally(() => {
          grant.validating = undefined;
        });
    }
    await grant.validating;
    if (!grants.has(grant.id)) throw new Error("Workbench folder is closed");
  }

  // Parked terminals are still live. Revalidate inactive projects too, and
  // close shells on revocation even when no keyboard input is received.
  setInterval(() => {
    for (const grant of grants.values()) {
      if (grant.authorization && Date.now() - grant.checkedAt > 10_000)
        void verify(grant).catch(() => {});
    }
  }, 10_000).unref();

  ipc.handle("workbench:chooseFolder", async ({ sender }) => {
    if (choosing) return null;
    const window = BrowserWindow.fromWebContents(sender);
    if (!window) return null;
    const current = watch(sender);
    choosing = true;
    try {
      const result = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
      if (!current() || result.canceled || !result.filePaths[0]) return null;
      const root = await resolveWorkbenchRoot(result.filePaths[0]);
      return current() ? grantFolder(sender, root) : null;
    } finally {
      choosing = false;
    }
  });
  ipc.on("workbench:releaseFolder", ({ sender }, id: string) => {
    const grant = grants.get(id);
    if (sender === owner && grant) release(grant);
  });

  ipc.handle("workbench:listDirectory", async ({ sender }, id: unknown, path: unknown) => {
    const grant = requireFolder(sender, id);
    await verify(grant);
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
      await verify(grant);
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

  const activeSession = (sender: WebContents, id: unknown) =>
    owner === sender && typeof id === "string"
      ? [...grants.values()].find((g) => g.session?.id === id)
      : undefined;
  ipc.handle(
    "workbench:terminalStart",
    async ({ sender }, folderId: unknown, rawId: unknown, cols: unknown, rows: unknown) => {
      const grant = requireFolder(sender, folderId);
      const id = terminalId.parse(rawId);
      const [width, height] = terminalSize.parse([cols, rows]);
      if (grant.session || activeSession(sender, id)) throw new Error("A terminal is already open");
      const pending: NonNullable<FolderGrant["session"]> = { id };
      grant.session = pending;
      try {
        const [{ spawn }] = await Promise.all([loadTerminal(), verify(grant)]);
        const cwd = await resolveWorkbenchPath(grant.root, "", true);
        if (grant.session !== pending || requireFolder(sender, folderId) !== grant) return;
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
            if (owner === sender && grants.has(grant.id) && !sender.isDestroyed())
              sender.send("workbench:terminalEvent", event);
          },
          () => {
            if (grant.session === pending) grant.session = undefined;
          },
        );
      } catch (error) {
        if (grant.session === pending) grant.session = undefined;
        throw error;
      }
    },
  );

  ipc.on("workbench:terminalWrite", ({ sender }, id: unknown, data: unknown) => {
    const grant = activeSession(sender, id);
    if (!grant || typeof data !== "string" || data.length > 64 * 1024) return;
    const write = () => activeSession(sender, id)?.session?.terminal?.write(data);
    if (grant.authorization && (grant.validating || Date.now() - grant.checkedAt > 3000))
      void verify(grant).then(write, () => {});
    else write();
  });
  ipc.on("workbench:terminalResize", ({ sender }, id: unknown, cols: unknown, rows: unknown) => {
    const size = terminalSize.safeParse([cols, rows]);
    if (size.success) activeSession(sender, id)?.session?.terminal?.resize(...size.data);
  });
  ipc.on("workbench:terminalAck", ({ sender }, id: unknown, sequence: unknown) => {
    if (typeof sequence === "number") activeSession(sender, id)?.session?.terminal?.ack(sequence);
  });
  ipc.on("workbench:terminalClose", ({ sender }, id: unknown) => {
    const grant = activeSession(sender, id);
    if (!grant?.session) return;
    const active = grant.session;
    if (active.terminal) active.terminal.close();
    else {
      grant.session = undefined;
      sender.send("workbench:terminalEvent", { kind: "exit", id: active.id, exitCode: 0 });
    }
  });
  return { reset, releaseProject };
}
