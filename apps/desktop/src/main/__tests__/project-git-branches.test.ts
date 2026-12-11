import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitBranchChange } from "@silverhand/client";
import { ProjectGit } from "../ipc/project-git";

const run = promisify(execFile);
async function fixture() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "maestro-branches-"));
  const root = path.join(dir, "repo");
  await mkdir(root);
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args])).stdout;
  await git("init", "-b", "master");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await git("remote", "add", "origin", "https://example.invalid/team/repo.git");
  const write = (name: string, content: string) => writeFile(path.join(root, name), content);
  const read = (name: string) => readFile(path.join(root, name), "utf8");
  await write("file.txt", "base\n");
  await write(".gitignore", "ignored.txt\n");
  await git("add", ".");
  await git("commit", "-m", "base");
  const service = new ProjectGit(path.join(dir, "bindings"));
  const repo = await service.bindChosen("user", "project", root);
  const branches = () => service.branches("user", "project", repo.id);
  const switchTo = async (target: GitBranchChange["target"]) =>
    service.switchBranch("user", "project", repo.id, {
      checkout: (await branches()).checkout,
      target,
    });
  return {
    dir,
    root,
    git,
    write,
    read,
    service,
    repo,
    branches,
    switchTo,
    clean: () => rm(dir, { recursive: true, force: true }),
  };
}

describe("project worktree branch switching", () => {
  it("waits for a slow, noisy checkout filter instead of killing a partially written worktree", async () => {
    const f = await fixture();
    try {
      await f.git("switch", "-c", "feature/filtered");
      await f.write(".gitattributes", "file.txt filter=slow\n");
      await f.write("file.txt", "filtered target\n");
      await f.git("add", ".");
      await f.git("commit", "-m", "filtered target");
      await f.git("switch", "master");
      await f.git("config", "filter.slow.smudge", "sleep 16; head -c 5000000 /dev/zero >&2; cat");
      await f.switchTo({ kind: "local", ref: "refs/heads/feature/filtered" });
      expect((await f.branches()).branch).toBe("feature/filtered");
      expect(await f.read("file.txt")).toBe("filtered target\n");
      expect((await f.git("status", "--porcelain")).trim()).toBe("");
    } finally {
      await f.clean();
    }
  }, 45000);

  it("rechecks authorization immediately before changing the checkout", async () => {
    const f = await fixture();
    try {
      const snapshot = await f.branches();
      await expect(
        f.service.switchBranch(
          "user",
          "project",
          f.repo.id,
          { checkout: snapshot.checkout, target: { kind: "create", name: "feature/forbidden" } },
          async () => {
            throw new Error("git_access_changed");
          },
        ),
      ).rejects.toThrow("git_access_changed");
      expect((await f.branches()).branch).toBe("master");
      expect((await f.branches()).branches.some((b) => b.name === "feature/forbidden")).toBe(false);
    } finally {
      await f.clean();
    }
  });

  it("creates a branch without losing staged, unstaged or untracked work, then switches existing branches", async () => {
    const f = await fixture();
    try {
      await f.write("file.txt", "staged\n");
      await f.git("add", "file.txt");
      await f.write("file.txt", "working\n");
      await f.write("new.txt", "new\n");
      const staged = await f.git("diff", "--cached"),
        working = await f.git("diff");
      const stale = await f.branches();
      await f.switchTo({ kind: "create", name: "feature/fullstack" });
      expect((await f.branches()).branch).toBe("feature/fullstack");
      expect(await f.git("diff", "--cached")).toBe(staged);
      expect(await f.git("diff")).toBe(working);
      expect(await f.read("new.txt")).toBe("new\n");
      expect(
        (await f.service.worktree("user", "project", f.repo.id))?.files.map((x) => x.area).sort(),
      ).toEqual(["staged", "unstaged", "untracked"]);
      await expect(
        f.service.switchBranch("user", "project", f.repo.id, {
          checkout: stale.checkout,
          target: { kind: "create", name: "stale" },
        }),
      ).rejects.toThrow("git_checkout_changed");
      for (const name of [
        "--force",
        "@{-1}",
        "has space",
        "feature/../bad",
        " feature/bad",
        "feature/bad\n",
      ]) {
        await expect(f.switchTo({ kind: "create", name })).rejects.toThrow("git_invalid_branch");
      }
      await expect(f.switchTo({ kind: "create", name: "master" })).rejects.toThrow(
        "git_branch_exists",
      );
      await f.git("add", ".");
      await f.git("commit", "-m", "feature");
      await f.switchTo({ kind: "local", ref: "refs/heads/master" });
      expect(await f.read("file.txt")).toBe("base\n");
      expect((await f.service.worktree("user", "project", f.repo.id))?.files).toEqual([]);
      await f.switchTo({ kind: "local", ref: "refs/heads/feature/fullstack" });
      expect(await f.read("file.txt")).toBe("working\n");
    } finally {
      await f.clean();
    }
  }, 30000);

  it("refuses overwriting tracked, untracked and ignored files without changing branch or contents", async () => {
    const f = await fixture();
    try {
      await f.git("switch", "-c", "feature/target");
      await f.write("file.txt", "target\n");
      await f.write("new.txt", "target new\n");
      await f.write("ignored.txt", "target ignored\n");
      await f.git("add", "file.txt", "new.txt");
      await f.git("add", "-f", "ignored.txt");
      await f.git("commit", "-m", "target");
      await f.git("switch", "master");
      await f.write("file.txt", "local\n");
      await f.write("new.txt", "local new\n");
      await f.write("ignored.txt", "local ignored\n");
      const switchToTarget = () => f.switchTo({ kind: "local", ref: "refs/heads/feature/target" });
      await expect(switchToTarget()).rejects.toThrow("git_switch_changes");
      expect(await f.read("file.txt")).toBe("local\n");
      await f.write("file.txt", "base\n");
      await expect(switchToTarget()).rejects.toThrow("git_switch_changes");
      expect(await f.read("new.txt")).toBe("local new\n");
      await rm(path.join(f.root, "new.txt"));
      await expect(switchToTarget()).rejects.toThrow("git_switch_changes");
      expect(await f.read("ignored.txt")).toBe("local ignored\n");
      expect((await f.branches()).branch).toBe("master");
      await rm(path.join(f.root, "ignored.txt"));
      await switchToTarget();
      expect((await f.branches()).branch).toBe("feature/target");
      expect(await f.read("file.txt")).toBe("target\n");
    } finally {
      await f.clean();
    }
  }, 30000);

  it("tracks remote branches, excludes symbolic refs and protects branches used by other worktrees", async () => {
    const f = await fixture();
    try {
      await f.git("update-ref", "refs/remotes/origin/feature/api", "HEAD");
      await f.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/feature/api");
      await f.git("worktree", "add", "-b", "feature/elsewhere", path.join(f.dir, "other"));
      const list = await f.branches();
      expect(list.branches.find((b) => b.ref === "refs/heads/feature/elsewhere")?.occupied).toBe(
        true,
      );
      expect(list.branches.find((b) => b.ref === "refs/heads/master")?.occupied).toBe(false);
      expect(list.branches.some((b) => b.ref === "refs/remotes/origin/HEAD")).toBe(false);
      await expect(
        f.switchTo({ kind: "local", ref: "refs/heads/feature/elsewhere" }),
      ).rejects.toThrow("git_branch_occupied");
      await f.switchTo({ kind: "remote", ref: "refs/remotes/origin/feature/api" });
      expect((await f.branches()).branch).toBe("feature/api");
      expect((await f.git("rev-parse", "--abbrev-ref", "@{upstream}")).trim()).toBe(
        "origin/feature/api",
      );
      await expect(
        f.switchTo({ kind: "remote", ref: "refs/remotes/origin/feature/api" }),
      ).rejects.toThrow("git_branch_exists");
      await expect(f.switchTo({ kind: "local", ref: "--force" })).rejects.toThrow(
        "git_branch_missing",
      );
      await f.git("switch", "--detach");
      expect((await f.branches()).branch).toBeNull();
      await f.switchTo({ kind: "create", name: "feature/from-detached" });
      expect((await f.branches()).branch).toBe("feature/from-detached");
    } finally {
      await f.clean();
    }
  }, 30000);

  it("rejects stale dialogs after an external commit or a rebind to another clone", async () => {
    const f = await fixture();
    try {
      let snapshot = await f.branches();
      await f.git("commit", "--allow-empty", "-m", "external");
      await expect(
        f.service.switchBranch("user", "project", f.repo.id, {
          checkout: snapshot.checkout,
          target: { kind: "create", name: "feature/stale" },
        }),
      ).rejects.toThrow("git_checkout_changed");
      snapshot = await f.branches();
      const clone = path.join(f.dir, "clone");
      await run("git", ["clone", f.root, clone]);
      await run("git", [
        "-C",
        clone,
        "remote",
        "set-url",
        "origin",
        "https://example.invalid/team/repo.git",
      ]);
      await f.service.bindChosen("user", "project", clone, f.repo);
      await expect(
        f.service.switchBranch("user", "project", f.repo.id, {
          checkout: snapshot.checkout,
          target: { kind: "create", name: "feature/stale" },
        }),
      ).rejects.toThrow("git_checkout_changed");
      expect((await f.branches()).branch).toBe("master");
      await f.service.forget("user", "project", f.repo.id);
      await expect(f.switchTo({ kind: "create", name: "feature/unlinked" })).rejects.toThrow(
        "git_unlinked",
      );
    } finally {
      await f.clean();
    }
  }, 30000);
});
