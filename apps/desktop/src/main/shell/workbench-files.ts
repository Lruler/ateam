import { lstat, opendir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { LocalWorkbenchDirectory } from "@silverhand/client";

const DIRECTORY_LIMIT = 1000;

export interface WorkbenchRoot {
  path: string;
  dev: bigint;
  ino: bigint;
}

interface WorkbenchPath extends WorkbenchRoot {
  verify(): Promise<void>;
}

export async function resolveWorkbenchRoot(path: string): Promise<WorkbenchRoot> {
  const canonical = await realpath(path);
  const info = await stat(canonical, { bigint: true });
  if (!info.isDirectory()) throw new Error("Workbench requires a directory");
  return { path: canonical, dev: info.dev, ino: info.ino };
}

export async function resolveWorkbenchPath(
  root: WorkbenchRoot,
  input: unknown,
  allowRoot = false,
): Promise<WorkbenchPath> {
  if (typeof input !== "string" || input.length > 4096) throw new Error("Invalid workbench path");
  const parts = input ? input.split("/") : [];
  if (
    (!parts.length && !allowRoot) ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\:\x00-\x1f\x7f]/.test(part))
  ) {
    throw new Error("Invalid workbench path");
  }
  const target = resolve(root.path, ...parts);
  const child = relative(root.path, target);
  if (child === ".." || child.startsWith(".." + sep) || isAbsolute(child)) {
    throw new Error("File is outside the workbench directory");
  }

  const parents = [
    root.path,
    ...parts.map((_part, index) => resolve(root.path, ...parts.slice(0, index + 1))),
  ];
  const readChain = async () => {
    if ((await realpath(target)) !== target)
      throw new Error("File is outside the workbench directory");
    const chain = await Promise.all(parents.map((path) => lstat(path, { bigint: true })));
    if (chain[0]?.dev !== root.dev || chain[0].ino !== root.ino)
      throw new Error("Workbench directory changed");
    if (
      chain.some(
        (info, index) => info.isSymbolicLink() || (index < chain.length - 1 && !info.isDirectory()),
      )
    )
      throw new Error("Workbench path changed");
    return chain;
  };
  const before = await readChain();
  const { dev, ino } = before[before.length - 1]!;
  return {
    path: target,
    dev,
    ino,
    async verify() {
      const after = await readChain();
      if (
        after.some(
          (info, index) => info.dev !== before[index]!.dev || info.ino !== before[index]!.ino,
        )
      )
        throw new Error("Workbench path changed");
    },
  };
}

export async function listWorkbenchDirectory(path: string): Promise<LocalWorkbenchDirectory> {
  const entries: LocalWorkbenchDirectory["entries"] = [];
  let truncated = false;
  for await (const entry of await opendir(path)) {
    if (!entry.isDirectory() && !entry.isFile()) continue;
    if (entry.name === ".git" || /[\\:\x00-\x1f\x7f]/.test(entry.name)) continue;
    if (entries.length === DIRECTORY_LIMIT) {
      truncated = true;
      break;
    }
    entries.push({ name: entry.name, kind: entry.isDirectory() ? "directory" : "file" });
  }
  entries.sort((a, b) =>
    a.kind === b.kind
      ? a.name.localeCompare(b.name, undefined, { numeric: true })
      : a.kind === "directory"
        ? -1
        : 1,
  );
  return { entries, truncated };
}
