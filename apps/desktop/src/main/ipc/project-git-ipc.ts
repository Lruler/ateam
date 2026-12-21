import { app, BrowserWindow, dialog } from "electron";
import { join } from "node:path";
import type { ProjectRepository } from "@ateam/shared";
import type { GitBranchChange } from "@ateam/client";
import type { GuardedIpcRegistrar } from "./guarded-ipc.js";
import { ProjectGit } from "./project-git.js";

export function registerProjectGit(
  ipc: GuardedIpcRegistrar,
  store: () => import("@ateam/host").ProjectWorkspaceStore,
  scope: () => string,
  projectAccess: (project: string) => Promise<{ canEdit: boolean; repos: ProjectRepository[] }>,
) {
  const git = new ProjectGit(join(app.getPath("userData"), "project-repositories"));
  async function authorized<T>(
    project: string,
    id: string,
    run: (scope: string, recheck: () => Promise<void>) => Promise<T>,
    requireEdit = false,
  ): Promise<T> {
    const who = scope();
    const recheck = async () => {
      const projectInfo = await projectAccess(project);
      if (
        !projectInfo.repos.some((r) => r.id === id) ||
        scope() !== who ||
        (requireEdit && !projectInfo.canEdit)
      )
        throw new Error("git_access_changed");
    };
    await recheck();
    const result = await run(who, recheck);
    if (scope() !== who) throw new Error("git_access_changed");
    return result;
  }
  ipc.handle(
    "project-git:choose",
    async (event, project: string, requested?: ProjectRepository) => {
      const who = scope(),
        info = await projectAccess(project);
      if (
        scope() !== who ||
        (requested ? !info.repos.some((r) => r.id === requested.id) : !info.canEdit)
      )
        throw new Error("git_access_changed");
      const win = BrowserWindow.fromWebContents(event.sender),
        options: Electron.OpenDialogOptions = { properties: ["openDirectory"] };
      const picked = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      if (picked.canceled || !picked.filePaths[0]) return null;
      const fresh = await projectAccess(project),
        existing = fresh.repos.find((r) => r.id === requested?.id);
      if (scope() !== who || (requested ? !existing : !fresh.canEdit))
        throw new Error("git_access_changed");
      return git.bindChosen(who, project, picked.filePaths[0], existing, fresh.repos);
    },
  );
  ipc.handle("project-git:forget", (_e, p: string, id: string) => git.forget(scope(), p, id));
  ipc.handle("project-git:worktree", (_e, p: string, id: string) =>
    authorized(p, id, (s) => git.worktree(s, p, id)),
  );
  ipc.handle("project-git:patch", (_e, p: string, id: string, key: string) =>
    authorized(p, id, (s) => git.patch(s, p, id, key)),
  );
  ipc.handle("project-git:trace", (_e, p: string, id: string, change: string, reported: string[]) =>
    authorized(p, id, async (s, check) => {
      const executions = await store().executions(p);
      const result = await git.trace(s, p, id, change, reported, executions);
      await check();
      return result;
    }),
  );
  ipc.handle(
    "project-git:associate",
    (_e, p: string, id: string, change: string, sha: string, attach: boolean) =>
      authorized(p, id, async (s, check) => {
        await check();
        await git.associate(s, p, id, change, sha, attach);
      }),
  );
  ipc.handle("project-git:history", (_e, p: string, id: string, offset: number, focus?: string) =>
    authorized(p, id, async (s, check) => {
      const history = await git.history(s, p, id, offset, focus);
      await check();
      return history;
    }),
  );
  ipc.handle(
    "project-git:commit",
    (_e, p: string, id: string, oid: string, parent: string | null) =>
      authorized(p, id, async (s, check) => {
        const diff = await git.commitDiff(s, p, id, oid, parent);
        await check();
        return diff;
      }),
  );
  ipc.handle("project-git:branches", (_e, p: string, id: string) =>
    authorized(p, id, (s) => git.branches(s, p, id)),
  );
  ipc.handle("project-git:switch-branch", (_e, p: string, id: string, change: GitBranchChange) =>
    authorized(p, id, (s, recheck) => git.switchBranch(s, p, id, change, recheck), true),
  );
  return git;
}
