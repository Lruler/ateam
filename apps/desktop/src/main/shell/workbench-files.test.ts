import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  listWorkbenchDirectory,
  resolveWorkbenchPath,
  resolveWorkbenchRoot,
} from "./workbench-files.js";

async function fixture<T>(run: (base: string) => Promise<T>): Promise<T> {
  const base = await mkdtemp(join(tmpdir(), "ateam-workbench-"));
  try {
    return await run(base);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

describe("local workbench folder grants", () => {
  it("lists regular entries and resolves only paths within the selected directory", async () => {
    await fixture(async (base) => {
      const dir = join(base, "project");
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(join(dir, "README"), "project");
      await writeFile(join(dir, "src", "app.ts"), "export {};");
      const root = await resolveWorkbenchRoot(dir);
      expect(await listWorkbenchDirectory(root.path)).toEqual({
        entries: [
          { name: "src", kind: "directory" },
          { name: "README", kind: "file" },
        ],
        truncated: false,
      });
      const selected = await resolveWorkbenchPath(root, "src/app.ts");
      expect(selected.path).toBe(join(root.path, "src", "app.ts"));
      await selected.verify();
      await expect(resolveWorkbenchPath(root, "../README")).rejects.toThrow();
      await expect(resolveWorkbenchPath(root, "/README")).rejects.toThrow();
    });
  });

  it("does not follow symlinks or reuse a grant after the directory was replaced", async () => {
    await fixture(async (base) => {
      const dir = join(base, "project");
      const other = join(base, "other");
      await Promise.all([mkdir(dir), mkdir(other)]);
      await symlink(other, join(dir, "shortcut"), "junction");
      const root = await resolveWorkbenchRoot(dir);
      expect((await listWorkbenchDirectory(root.path)).entries).toEqual([]);
      await expect(resolveWorkbenchPath(root, "shortcut")).rejects.toThrow();
      await rename(dir, join(base, "old-project"));
      await mkdir(dir);
      await expect(resolveWorkbenchPath(root, "", true)).rejects.toThrow("directory changed");
    });
  });
});
