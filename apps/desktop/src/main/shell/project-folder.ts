import { randomUUID } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ProjectFolderDraft } from "@ateam/client";
import type { ProjectRepository } from "@ateam/shared";
import { inspectCheckout, inspectChosenRepository } from "../ipc/project-git.js";
import {
  resolveWorkbenchPath,
  resolveWorkbenchRoot,
  type WorkbenchRoot,
} from "./workbench-files.js";

export interface ChosenProjectFolder {
  root: WorkbenchRoot;
  draft: ProjectFolderDraft;
  candidates: Map<string, { root: WorkbenchRoot; repo: ProjectRepository }>;
}

async function hasGit(root: string) {
  const marker = await lstat(join(root, ".git")).catch(() => null);
  return marker?.isDirectory() || marker?.isFile();
}

// Inspect the selected root OR its direct subdirectories, never symlinks, parent
// repositories, dependency trees or arbitrary paths supplied by the renderer.
export async function scanProjectFolder(
  path: string,
  known: ProjectRepository[] = [],
): Promise<ChosenProjectFolder> {
  const root = await resolveWorkbenchRoot(path);
  const candidates: ChosenProjectFolder["candidates"] = new Map();
  const draft: ProjectFolderDraft = {
    token: randomUUID(),
    path: root.path,
    name: basename(root.path) || root.path,
    repositories: [],
    truncated: false,
  };
  const roots = [];
  if (await hasGit(root.path)) roots.push(root);
  else {
    let directories = 0;
    for await (const entry of await opendir(root.path)) {
      if (!entry.isDirectory() || entry.name === "node_modules" || entry.name === ".git") continue;
      if (++directories > 1000) {
        draft.truncated = true;
        break;
      }
      if (!(await hasGit(join(root.path, entry.name)))) continue;
      if (roots.length === 16) {
        draft.truncated = true;
        break;
      }
      const child = await resolveWorkbenchPath(root, entry.name).catch(() => null);
      if (child) roots.push(child);
    }
  }
  roots.sort((a, b) => a.path.localeCompare(b.path));
  for (const folder of roots) {
    const key = randomUUID();
    // A checkout without a remote or a first commit is usable locally but
    // has no stable shared ID. Do not initialize it just to obtain one.
    const found = await inspectChosenRepository(folder.path, undefined, known).catch(
      (error: unknown) => {
        if (error instanceof Error && error.message === "git_empty") return null;
        throw error;
      },
    );
    const repository = found?.repo ?? null;
    if (repository) candidates.set(key, { root: folder, repo: repository });
    draft.repositories.push({
      key,
      name: basename(folder.path),
      repository,
      ...(await inspectCheckout(folder.path)),
    });
  }
  await resolveWorkbenchPath(root, "", true);
  return { root, draft, candidates };
}

export async function validateProjectSelection(
  choice: ChosenProjectFolder,
  keys: string[],
  shared: ProjectRepository[],
) {
  await resolveWorkbenchPath(choice.root, "", true);
  const seen = new Set<string>();
  return Promise.all(
    keys.map(async (key) => {
      const candidate = choice.candidates.get(key);
      const existing = shared.find((repo) => repo.id === candidate?.repo.id);
      if (!candidate || !existing || seen.has(existing.id)) throw new Error("git_access_changed");
      seen.add(existing.id);
      await resolveWorkbenchPath(candidate.root, "", true);
      const { root } = await inspectChosenRepository(candidate.root.path, existing);
      return { root, id: existing.id, existing };
    }),
  );
}
