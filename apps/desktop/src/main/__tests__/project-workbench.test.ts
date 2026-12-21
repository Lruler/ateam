import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  realpath,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectRepository } from "@ateam/shared";
import type { LocalProjectWorkspace, ProjectFolderDraft } from "@ateam/client";
import { ProjectWorkspaceStore } from "@ateam/host";
import type { GuardedIpcRegistrar } from "../ipc/guarded-ipc";
import { ProjectGit } from "../ipc/project-git";
import { registerLocalWorkbenchIpc } from "../shell/local-workbench";

const native = vi.hoisted(() => ({
  pick: vi.fn(),
  spawn: vi.fn((_file: string, _args: string[], _opts: { cwd: string }) => ({
    write: vi.fn(),
    kill: vi.fn(),
    onData: () => ({ dispose() {} }),
    onExit: () => ({ dispose() {} }),
  })),
}));
vi.mock("electron", () => ({
  dialog: { showOpenDialog: native.pick },
  BrowserWindow: { fromWebContents: () => ({}) },
}));
vi.mock("node-pty", () => ({ spawn: native.spawn }));

const run = promisify(execFile);
const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
const listeners = new Map<string, (...args: unknown[]) => unknown>();
const register = (name: string, listener: (...args: unknown[]) => unknown) =>
  listeners.set(name, listener);
const ipc = { handle: register, on: register } as unknown as GuardedIpcRegistrar;
const invoke = async <T = void>(name: string, ...args: unknown[]) =>
  (await listeners.get("workbench:" + name)!({ sender }, ...args)) as T;

let base: string, root: string, scope: string, repos: ProjectRepository[], allowed: boolean;
let registration: ReturnType<typeof registerLocalWorkbenchIpc>;
let git: ProjectGit;
const store = () => new ProjectWorkspaceStore(base, scope, "host-one");
const choose = async (project?: string) => {
  native.pick.mockResolvedValueOnce({ canceled: false, filePaths: [root] });
  return invoke<ProjectFolderDraft>("chooseProjectFolder", project);
};
const open = (id: string, target?: unknown) =>
  invoke<LocalProjectWorkspace>("openProjectFolder", id, target);

beforeEach(async () => {
  native.spawn.mockClear();
  sender.send.mockClear();
  base = await realpath(await mkdtemp(join(tmpdir(), "ateam-workbench-")));
  root = join(base, "user files");
  await mkdir(root);
  scope = '["embedded","alice"]';
  allowed = true;
  repos = [];
  git = new ProjectGit(join(base, "git-bindings"));
  registration = registerLocalWorkbenchIpc(ipc, {
    git,
    scope: () => scope,
    store,
    access: async () => {
      if (!allowed) throw new Error("git_access_changed");
      return { canEdit: true, repos };
    },
  });
});
afterEach(async () => {
  registration.reset();
  await rm(base, { recursive: true, force: true });
});

describe("project folder grants through the desktop IPC boundary", () => {
  it("persists explicit access, restores files, and rejects a replaced directory without creating Git metadata", async () => {
    await writeFile(join(root, "notes.md"), "draft");
    const draft = await choose();
    expect(draft.repositories).toEqual([]);
    expect(await store().read("p")).toBeNull();
    await invoke("adoptProjectFolder", "p", draft.token, [], false);
    await expect(invoke("adoptProjectFolder", "q", draft.token, [], true)).rejects.toThrow(
      "expired",
    );
    const first = await open("p");
    expect(first).toMatchObject({ root, agentAccess: false });
    await invoke("allowProjectAgent", "p", first.id, true);
    registration.reset();
    const restored = await open("p");
    expect(restored.agentAccess).toBe(true);
    expect(restored.folder.id).not.toBe(first.folder.id);
    expect(await invoke("listDirectory", restored.folder.id, "")).toEqual({
      entries: [{ name: "notes.md", kind: "file" }],
      truncated: false,
    });
    await expect(invoke("readFile", restored.folder.id, "../secret")).rejects.toThrow();
    await invoke("terminalStart", restored.folder.id, randomUUID(), 80, 24);
    expect(native.spawn.mock.calls[0]?.[2].cwd).toBe(root);
    expect(await readdir(root)).toEqual(["notes.md"]);
    await rename(root, root + "-old");
    await mkdir(root);
    await expect(invoke("listDirectory", restored.folder.id, "")).rejects.toThrow();
    expect(await open("p")).toBeNull();
    expect(native.spawn.mock.results[0]?.value.kill).toHaveBeenCalled();
  });

  it("keeps the pending choice scoped to the same account, project and renderer document", async () => {
    const first = await choose("p");
    await expect(invoke("adoptProjectFolder", "q", first.token, [], false)).rejects.toThrow();
    scope = '["embedded","bob"]';
    await expect(invoke("adoptProjectFolder", "p", first.token, [], false)).rejects.toThrow();
    scope = '["embedded","alice"]';
    await invoke("discardProjectFolder", first.token);
    await expect(invoke("adoptProjectFolder", "p", first.token, [], false)).rejects.toThrow();
    const next = await choose("p");
    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    await expect(invoke("adoptProjectFolder", "p", next.token, [], false)).rejects.toThrow();
    const last = await choose("p");
    allowed = false;
    await expect(invoke("adoptProjectFolder", "p", last.token, [], true)).rejects.toThrow();
    expect(await store().read("p")).toBeNull();
  });

  it("links only server-confirmed checkouts and keeps terminal sessions attached to their original project and repo", async () => {
    for (const name of ["api", "web"]) {
      const path = join(root, name);
      await mkdir(path);
      await run("git", ["-C", path, "init", "-b", "main"]);
      await run("git", [
        "-C",
        path,
        "remote",
        "add",
        "origin",
        "https://user:secret@example.org/team/" + name + ".git?secret",
      ]);
      await writeFile(join(path, "uncommitted.md"), name);
    }
    await symlink(join(root, "web"), join(root, "symlink"), "dir");
    const draft = await choose();
    expect(draft.repositories.map((r) => r.name)).toEqual(["api", "web"]);
    expect(draft.repositories[0]).toMatchObject({
      branch: "main",
      changedFiles: 1,
      repository: { url: "https://example.org/team/api" },
    });
    const keys = draft.repositories.map((r) => r.key);
    repos = draft.repositories.map((r) => r.repository!);
    await invoke("adoptProjectFolder", "p", draft.token, keys, true);
    const select = (index: number) => open("p", { repositoryId: repos[index]!.id });
    const api = await select(0);
    expect(api.folder.path).toBe(join(root, "api"));
    const shell = randomUUID();
    await invoke("terminalStart", api.folder.id, shell, 100, 35);
    const web = await select(1);
    const shell2 = randomUUID();
    await invoke("terminalStart", web.folder.id, shell2, 100, 35);
    expect(native.spawn.mock.calls.map((args) => args[2].cwd)).toEqual([
      join(root, "api"),
      join(root, "web"),
    ]);
    expect((await open("p")).folder.id).toBe(web.folder.id);
    expect((await select(0)).folder.id).toBe(api.folder.id);
    await invoke("terminalWrite", shell, "pwd\n");
    expect(native.spawn.mock.results[0]?.value.write).toHaveBeenCalledWith("pwd\n");
    expect(native.spawn.mock.results[1]?.value.write).not.toHaveBeenCalled();
    await expect(open("p", { repositoryId: randomUUID() })).rejects.toThrow();
    await expect(open("p", { executionId: randomUUID() })).rejects.toThrow();
    await expect(open("p", { path: "/" })).rejects.toThrow();
    expect(await git.worktree(scope, "p", repos[0]!.id)).toMatchObject({ root: join(root, "api") });
    await invoke("forgetProjectFolder", "p", api.id);
    expect(await git.worktree(scope, "p", repos[0]!.id)).toBeNull();
    expect(await store().read("p")).toBeNull();
    expect(
      native.spawn.mock.results.every((result) => result.value.kill.mock.calls.length === 1),
    ).toBe(true);
    await expect(invoke("readFile", api.folder.id, "uncommitted.md")).rejects.toThrow();
  }, 30000);

  it("opens a verified task checkout without changing the project's selected repo or original shell", async () => {
    const localGit = (...args: string[]) => run("git", ["-C", root, ...args]);
    await localGit("init", "-b", "main");
    await writeFile(join(root, "README"), "baseline");
    await localGit("add", "README");
    await localGit(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "baseline",
    );
    const selected = await choose();
    const candidate = selected.repositories[0]!;
    repos = [candidate.repository!];
    await invoke("adoptProjectFolder", "p", selected.token, [candidate.key], true);
    const main = await open("p");
    const mainShell = randomUUID();
    await invoke("terminalStart", main.folder.id, mainShell, 100, 40);
    const backend = "http://127.0.0.1:3000";
    ProjectWorkspaceStore.activate(base, scope, "host-one", backend);
    try {
      const plan = await ProjectWorkspaceStore.resolve(base, "host-one", backend, {
        workspace_id: "p",
        user_id: "alice",
        task_id: "task",
        repository_ids: [candidate.repository!.id],
        run_id: "run",
        stage: "work",
      });
      expect(plan).not.toBeNull();
      const where = await plan!.prepare();
      await plan!.record(where, "agent", Date.now());
      expect(where.root).not.toBe(root);
      const fresh = await open("p");
      expect(await invoke("projectExecutions", "p", main.id)).toEqual(fresh.executions);
      const execution = fresh.executions.find((run) => run.taskId === "task")!;
      expect(execution).toMatchObject({ agentId: "agent", root: where.root });
      const working = await open("p", { executionId: execution.id });
      await invoke("terminalStart", working.folder.id, randomUUID(), 100, 40);
      expect(native.spawn.mock.calls.map((args) => args[2].cwd)).toEqual([root, where.root]);
      expect((await open("p")).folder.id).toBe(main.folder.id);
      expect(native.spawn.mock.results[0]!.value.kill).not.toHaveBeenCalled();
      await invoke("allowProjectAgent", "p", main.id, false);
      expect(await plan!.authorized()).toBe(false);
      allowed = false;
      await expect(invoke("listDirectory", working.folder.id, "")).rejects.toThrow();
      expect(native.spawn.mock.results[1]!.value.kill).toHaveBeenCalled();
    } finally {
      ProjectWorkspaceStore.deactivate(base);
    }
  }, 30000);

  it("requires fresh selection even for a previously attached Git checkout", async () => {
    await run("git", ["-C", root, "init", "-b", "main"]);
    await run("git", ["-C", root, "remote", "add", "origin", "git@example.org:team/repo.git"]);
    repos = [await git.bindChosen(scope, "p", root)];
    expect(await open("p")).toBeNull();
    const first = await choose("p");
    expect(first.repositories[0]!.repository).toEqual(repos[0]);
    repos = [];
    await expect(
      invoke("adoptProjectFolder", "p", first.token, [first.repositories[0]!.key], true),
    ).rejects.toThrow();
    expect(await open("p")).toBeNull();
  });
});
