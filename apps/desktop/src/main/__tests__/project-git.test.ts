import { describe, it, expect } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readFile,
  rename,
  symlink,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ProjectGit } from "../ipc/project-git";
const run = promisify(execFile);

describe("user-selected project Git checkout", () => {
  it("keeps repositories with matching branch and file names independent in one project", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ateam-git-multi-"));
    const service = new ProjectGit(path.join(dir, "bindings"));
    try {
      const repositories = [];
      for (const name of ["frontend", "backend"]) {
        const root = path.join(dir, name);
        await mkdir(root);
        const git = (...args: string[]) => run("git", ["-C", root, ...args]);
        await git("init", "-b", "main");
        await git("config", "user.name", "Test");
        await git("config", "user.email", "test@example.invalid");
        await git("remote", "add", "origin", `https://example.invalid/team/${name}.git`);
        await writeFile(path.join(root, "index.ts"), `${name} before\n`);
        await git("add", ".");
        await git("commit", "-m", "base");
        await git("switch", "-c", "feature");
        await writeFile(path.join(root, "index.ts"), `${name} after\n`);

        const repo = await service.bindChosen("user", "project", root, undefined, repositories);
        repositories.push(repo);
        const comparison = (await service.worktree("user", "project", repo.id))!;
        expect(
          await service.patch("user", "project", repo.id, comparison.files[0]!.key),
        ).toMatchObject({
          kind: "patch",
          text: expect.stringContaining(`-${name} before\n+${name} after`),
        });
      }
      const [frontend, backend] = repositories;
      expect(frontend!.id).not.toBe(backend!.id);
      expect(
        (
          await service.bindChosen(
            "user",
            "project",
            path.join(dir, "frontend"),
            undefined,
            repositories,
          )
        ).id,
      ).toBe(frontend!.id);
      await service.forget("user", "project", frontend!.id);
      expect(await service.worktree("user", "project", frontend!.id)).toBeNull();
      expect((await service.worktree("user", "project", backend!.id))?.branch).toBe("feature");
      expect(await readFile(path.join(dir, "frontend", "index.ts"), "utf8")).toBe(
        "frontend after\n",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("shows staged and working changes independently, including new files, renames and deletions", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ateam-git-test-"));
    try {
      const root = path.join(dir, "checkout"),
        service = new ProjectGit(path.join(dir, "bindings"));
      await mkdir(root);
      const git = (...args: string[]) => run("git", ["-C", root, ...args]);
      await git("init", "-b", "main");
      await git("config", "user.name", "Test");
      await git("config", "user.email", "test@example.invalid");
      await mkdir(path.join(root, "sub"));
      await writeFile(path.join(root, "sub", "商品.ts"), "committed\n");
      await writeFile(path.join(root, "delete.txt"), "removed\n");
      await writeFile(path.join(root, "old.md"), "rename me\n");
      await writeFile(path.join(root, ".gitignore"), "ignored.txt\n");
      await git("add", ".");
      await git("commit", "-m", "base");
      const repo = await service.bindChosen("user", "project", root);
      await expect(service.bindChosen("user", "project", path.join(root, "sub"))).rejects.toThrow(
        "git_choose_root",
      );
      expect((await service.worktree("user", "project", repo.id))?.files).toEqual([]);
      await git("switch", "-c", "feature/worktree");
      await writeFile(path.join(root, "sub", "商品.ts"), "staged\n");
      await git("add", ".");
      await writeFile(path.join(root, "sub", "商品.ts"), "working\n");
      await git("mv", "old.md", "new.md");
      await rm(path.join(root, "delete.txt"));
      await writeFile(path.join(root, "sub", "new\nfile.ts"), "new file\n");
      await writeFile(path.join(root, "blob.bin"), Buffer.from([0, 1, 2]));
      await writeFile(path.join(root, "ignored.txt"), "ignored\n");
      await writeFile(path.join(root, "large.txt"), "x".repeat(600000));
      const external = path.join(dir, "external.txt");
      await writeFile(external, "DO_NOT_READ_OUTSIDE_CHECKOUT");
      await symlink(external, path.join(root, "link.txt"));
      const index = await readFile(path.join(root, ".git", "index"));
      const result = (await service.worktree("user", "project", repo.id))!;
      expect(result.branch).toBe("feature/worktree");
      expect(result.root).toBe(await realpath(root));
      expect(result.files.some((f) => f.path === "ignored.txt")).toBe(false);
      expect(result.files.find((f) => f.path === "new.md")).toMatchObject({
        area: "staged",
        status: "R",
        oldPath: "old.md",
      });
      const patch = async (name: string, area?: string) =>
        service.patch(
          "user",
          "project",
          repo.id,
          result.files.find((f) => f.path === name && (!area || f.area === area))!.key,
        );
      expect(await patch("sub/商品.ts", "staged")).toMatchObject({
        kind: "patch",
        text: expect.stringContaining("-committed\n+staged"),
      });
      expect(await patch("sub/商品.ts", "unstaged")).toMatchObject({
        kind: "patch",
        text: expect.stringContaining("-staged\n+working"),
      });
      expect(await patch("sub/new\nfile.ts")).toMatchObject({
        kind: "patch",
        text: expect.stringContaining("+new file"),
      });
      expect(await patch("delete.txt")).toMatchObject({
        kind: "patch",
        text: expect.stringContaining("-removed"),
      });
      expect(await patch("blob.bin")).toEqual({ kind: "binary" });
      expect(await patch("large.txt")).toEqual({ kind: "large" });
      expect(JSON.stringify(await patch("link.txt"))).not.toContain("DO_NOT_READ_OUTSIDE_CHECKOUT");
      expect(
        await service.patch(
          "user",
          "project",
          repo.id,
          "untracked:" + Buffer.from("../external.txt").toString("base64url"),
        ),
      ).toEqual({ kind: "metadata" });
      expect(await readFile(path.join(root, ".git", "index"))).toEqual(index);
      await git("add", ".");
      await git("commit", "-m", "all changes committed");
      expect((await service.worktree("user", "project", repo.id))?.files).toEqual([]);
      await git("switch", "--detach");
      const detached = (await service.worktree("user", "project", repo.id))!;
      expect(detached.branch).toBeNull();
      expect(detached.head).toMatch(/^[a-f0-9]{40}$/);
      expect(await service.worktree("different-user", "project", repo.id)).toBeNull();
      await rename(root, path.join(dir, "preserved"));
      expect(await service.worktree("user", "project", repo.id)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  it("reads additions before the first commit and conflict markers during a merge", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ateam-git-initial-"));
    try {
      const root = path.join(dir, "checkout"),
        service = new ProjectGit(path.join(dir, "bindings"));
      await mkdir(root);
      const git = (...args: string[]) => run("git", ["-C", root, ...args]);
      await git("init", "-b", "main");
      await git("config", "user.name", "Test");
      await git("config", "user.email", "test@example.invalid");
      await git("remote", "add", "origin", "https://example.invalid/empty.git");
      const repo = await service.bindChosen("user", "project", root);
      await writeFile(path.join(root, "file.txt"), "base\n");
      await git("add", ".");
      const initial = (await service.worktree("user", "project", repo.id))!;
      expect(initial).toMatchObject({ branch: "main", head: null });
      expect(await service.patch("user", "project", repo.id, initial.files[0]!.key)).toMatchObject({
        kind: "patch",
        text: expect.stringContaining("+base"),
      });
      await git("commit", "-m", "base");
      await git("switch", "-c", "other");
      await writeFile(path.join(root, "file.txt"), "other\n");
      await git("commit", "-am", "other");
      await git("switch", "main");
      await writeFile(path.join(root, "file.txt"), "main\n");
      await git("commit", "-am", "main");
      await expect(git("merge", "other")).rejects.toThrow();
      const conflict = (await service.worktree("user", "project", repo.id))!.files[0]!;
      expect(conflict).toMatchObject({ area: "conflict", status: "U" });
      expect(await service.patch("user", "project", repo.id, conflict.key)).toMatchObject({
        kind: "patch",
        text: expect.stringContaining("<<<<<<< HEAD"),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);
});

it("traces only explicit task trailers across a merge and compares against each parent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "delivery-git-"));
  const service = new ProjectGit(path.join(root, ".store"));
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args])).stdout.trim();
  try {
    await git("init", "-b", "main");
    await git("config", "user.name", "Test");
    await git("config", "user.email", "test@example.invalid");
    const task = "920f99ee-26bc-4519-95f4-85a132463831";
    await git("commit", "--allow-empty", "-m", "start");
    await git("switch", "-c", "fix");
    await writeFile(path.join(root, "patch.txt"), "verified\n");
    await git("add", "patch.txt");
    await git("commit", "-m", "change", "-m", "Ateam-Task: " + task);
    const change = await git("rev-parse", "HEAD");
    await git("switch", "main");
    await git("commit", "--allow-empty", "-m", "discussion of Ateam-Task: " + task);
    const first = await git("rev-parse", "HEAD");
    await git("merge", "--no-ff", "fix", "-m", "merge");
    const head = await git("rev-parse", "HEAD");
    const { id } = await service.bindChosen("me", "p", root);
    const graph = await service.history("me", "p", id, 0);
    const blob = await git("rev-parse", "HEAD:patch.txt");
    await service.associate("me", "p", id, "item", change, true);
    expect(await service.trace("me", "p", id, "item", [blob], [])).toMatchObject([
      { id: change, manual: true, refs: expect.arrayContaining(["refs/heads/main"]) },
    ]);
    expect(await service.trace("me", "p", id, "other", [blob], [])).toEqual([]);
    await service.associate("me", "p", id, "item", change, false);
    expect(await service.trace("me", "p", id, "item", [], [])).toEqual([]);
    expect(graph.commits[0]).toMatchObject({ id: head, parents: [first, change] });
    expect(graph.commits.filter((c) => c.tasks.includes(task)).map((c) => c.id)).toEqual([change]);
    expect(await service.commitDiff("me", "p", id, head, first)).toContain("+verified");
    expect(await service.commitDiff("me", "p", id, head, change)).toBe("");
    await expect(service.commitDiff("me", "p", id, head, "--help")).rejects.toThrow();
    await expect(service.history("other", "p", id, 0)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
