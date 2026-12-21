import { BrowserWindow, dialog, type WebContents } from "electron";
import { z } from "zod";
import type { LocalProjectWorkspace, LocalWorkbenchFolder } from "@ateam/client";
import type { ProjectRepository } from "@ateam/shared";
import type { ProjectWorkspaceStore } from "@ateam/host";
import type { GuardedIpcRegistrar } from "../ipc/guarded-ipc.js";
import type { ProjectGit } from "../ipc/project-git.js";
import {
  scanProjectFolder,
  validateProjectSelection,
  type ChosenProjectFolder,
} from "./project-folder.js";
import { resolveWorkbenchRoot, type WorkbenchRoot } from "./workbench-files.js";

export interface ProjectWorkbenchDeps {
  git: ProjectGit;
  scope(): string;
  store(): ProjectWorkspaceStore;
  access(project: string): Promise<{ canEdit: boolean; repos: ProjectRepository[] }>;
}

type ProjectAuthorization = {
  project: string;
  key: string;
  validate(): Promise<void>;
};

interface PendingChoice {
  choice: ChosenProjectFolder;
  scope: string;
  project?: string;
  sender: WebContents;
  expires: number;
}

const targetSchema = z
  .union([
    z.object({ repositoryId: z.string().uuid().nullable() }).strict(),
    z.object({ executionId: z.string().min(1).max(256) }).strict(),
  ])
  .optional();

export function registerProjectWorkbench(
  ipc: GuardedIpcRegistrar,
  deps: ProjectWorkbenchDeps,
  folders: {
    watch(sender: WebContents): () => boolean;
    grant(
      sender: WebContents,
      root: WorkbenchRoot,
      authorization: ProjectAuthorization,
    ): LocalWorkbenchFolder;
    release(project: string): void;
  },
) {
  const pending = new Map<string, PendingChoice>();
  type Binding = Awaited<ReturnType<ProjectWorkspaceStore["read"]>>;
  const checks = new Map<string, Promise<Binding>>();
  function verifyProject(project: string, store: ProjectWorkspaceStore) {
    const key = JSON.stringify([deps.scope(), project]);
    let check = checks.get(key);
    if (!check) {
      check = Promise.all([deps.access(project), store.read(project)])
        .then(([fresh, saved]) => {
          if (saved?.repositories.some((local) => !fresh.repos.some((r) => r.id === local.id)))
            throw new Error("git_access_changed");
          return saved;
        })
        .finally(() => checks.delete(key));
      checks.set(key, check);
    }
    return check;
  }
  const busy = new Set<string>();
  const check = (current: () => boolean) => {
    if (!current()) throw new Error("git_access_changed");
  };
  async function update<T>(project: string, run: () => Promise<T>) {
    if (busy.has(project)) throw new Error("workbench_busy");
    busy.add(project);
    try {
      return await run();
    } finally {
      busy.delete(project);
    }
  }
  const authorize = async (project: string, sender: WebContents) => {
    const current = folders.watch(sender);
    const scope = deps.scope();
    const store = deps.store();
    const access = await deps.access(project);
    check(current);
    return { scope, current, store, access };
  };

  ipc.handle("workbench:chooseProjectFolder", async ({ sender }, project?: string) => {
    const scope = deps.scope();
    const current = folders.watch(sender);
    const known = project === undefined ? [] : (await deps.access(project)).repos;
    const win = BrowserWindow.fromWebContents(sender);
    if (!win || !current()) return null;
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0] || !current()) return null;
    const choice = await scanProjectFolder(result.filePaths[0], known);
    check(current);
    const now = Date.now();
    for (const [token, record] of pending)
      if (record.expires <= now || (record.project === project && record.sender === sender))
        pending.delete(token);
    pending.set(choice.draft.token, { choice, scope, sender, project, expires: now + 30 * 60_000 });
    return choice.draft;
  });

  ipc.on("workbench:discardProjectFolder", ({ sender }, token: string) => {
    if (pending.get(token)?.sender === sender) pending.delete(token);
  });

  ipc.handle(
    "workbench:adoptProjectFolder",
    ({ sender }, project: string, token: string, keys: unknown, allow: unknown) =>
      update(project, async () => {
        const record = pending.get(token);
        if (
          !record ||
          record.sender !== sender ||
          record.scope !== deps.scope() ||
          record.expires <= Date.now() ||
          (record.project !== undefined && project !== record.project)
        )
          throw new Error("workbench_expired");
        pending.delete(token);
        const { scope, current, store, access } = await authorize(project, sender);
        const agentAccess = z.boolean().parse(allow);
        const selected = await validateProjectSelection(
          record.choice,
          z.array(z.string().uuid()).max(16).parse(keys),
          access.repos,
        );
        const old = await store.read(project);
        check(current);
        // Only identities confirmed by the backend can populate Git's separate,
        // read-only checkout map. An existing Git mapping is never a grant.
        for (const { root, existing } of selected) {
          await deps.git.bindChosen(scope, project, root, existing);
          check(current);
        }
        const root = record.choice.root.path;
        await store.bind(project, {
          root,
          repositories: selected.map(({ id, root }) => ({ id, root })),
          activeRepositoryId: selected.find((repo) => repo.root === root)?.id ?? null,
          agentAccess,
        });
        check(current);
        folders.release(project);
        for (const repo of old?.repositories ?? []) {
          if (!selected.some(({ id }) => repo.id === id))
            await deps.git.forget(scope, project, repo.id);
        }
      }),
  );

  ipc.handle("workbench:projectExecutions", async ({ sender }, project: string, id: string) => {
    const { store, current, access } = await authorize(project, sender);
    const binding = await store.read(project);
    if (binding?.id !== id) throw new Error("git_access_changed");
    if (binding.repositories.some((r) => !access.repos.some((s) => s.id === r.id))) {
      folders.release(project);
      if (binding.agentAccess) await store.setAgentAccess(project, false);
      throw new Error("git_access_changed");
    }
    const result = await store.executions(project);
    check(current);
    return result;
  });

  ipc.handle("workbench:projectFolderSummary", async ({ sender }, project: string) => {
    const { store, current } = await authorize(project, sender);
    const binding = await store.read(project);
    check(current);
    return binding
      ? { id: binding.id, root: binding.root, agentAccess: binding.agentAccess }
      : null;
  });

  ipc.handle(
    "workbench:openProjectFolder",
    async ({ sender }, project: string, raw: unknown): Promise<LocalProjectWorkspace | null> => {
      const target = targetSchema.parse(raw);
      const { current, store, access } = await authorize(project, sender);
      const binding =
        target && "repositoryId" in target
          ? await update(project, () => store.select(project, target.repositoryId))
          : await store.read(project);
      check(current);
      if (!binding) {
        folders.release(project);
        return null;
      }
      const executions = await store.executions(project);
      const execution =
        target && "executionId" in target
          ? executions.find((e) => e.id === target.executionId)
          : null;
      if (target && "executionId" in target && !execution)
        throw new Error("workbench_execution_missing");
      if (binding.repositories.some((r) => !access.repos.some((s) => s.id === r.id))) {
        folders.release(project);
        if (binding.agentAccess) await store.setAgentAccess(project, false);
        throw new Error("git_access_changed");
      }
      const repositories = binding.repositories.map(({ id, root }) => {
        const shared = access.repos.find((r) => r.id === id);
        if (!shared) throw new Error("git_access_changed");
        return { id, root, name: shared.name };
      });
      const repo = repositories.find((r) => r.id === binding.activeRepositoryId);
      const root = await resolveWorkbenchRoot(execution?.root ?? repo?.root ?? binding.root);
      const validate = async () => {
        const saved = await verifyProject(project, deps.store());
        if (
          !saved ||
          saved.id !== binding.id ||
          (execution && (await store.execution(project, execution.id))?.root !== root.path)
        )
          throw new Error("git_access_changed");
        check(current);
      };
      check(current);
      const folder = folders.grant(sender, root, {
        project,
        key: JSON.stringify([project, binding.id, execution?.id ?? null, root.path]),
        validate,
      });
      return {
        projectId: project,
        id: binding.id,
        root: binding.root,
        agentAccess: binding.agentAccess,
        activeRepositoryId: binding.activeRepositoryId,
        executionId: execution?.id ?? null,
        repositories,
        executions,
        folder,
      };
    },
  );

  ipc.handle(
    "workbench:allowProjectAgent",
    ({ sender }, project: string, id: string, allow: unknown) =>
      update(project, async () => {
        const { store, current } = await authorize(project, sender);
        if ((await store.read(project))?.id !== id || !current())
          throw new Error("git_access_changed");
        await store.setAgentAccess(project, z.boolean().parse(allow));
      }),
  );
  ipc.handle("workbench:forgetProjectFolder", ({ sender }, project: string, id: string) =>
    update(project, async () => {
      const { scope, store, current } = await authorize(project, sender);
      const binding = await store.read(project);
      if (!binding || binding.id !== id || !current()) throw new Error("git_access_changed");
      await store.forget(project);
      folders.release(project);
      await Promise.all(
        binding.repositories.map((repo) => deps.git.forget(scope, project, repo.id)),
      );
    }),
  );
  return () => pending.clear();
}
