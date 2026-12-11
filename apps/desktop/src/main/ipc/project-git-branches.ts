import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import type { GitBranch, GitBranches, GitBranchChange } from "@silverhand/client";
import { git, gitWrite, GitCommandError } from "./project-git-command";

export async function readBranches(root: string): Promise<GitBranches> {
  const [branch, head, rows] = await Promise.all([
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])
      .then((v) => v.trimEnd())
      .catch(() => null),
    git(root, ["rev-parse", "--verify", "HEAD"])
      .then((v) => v.trim())
      .catch(() => null),
    git(root, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname)%00%(symref)%00%(worktreepath)%00",
      "refs/heads",
      "refs/remotes",
    ]),
  ]);
  const branches: GitBranch[] = [];
  for (const row of rows.split("\0\n").filter(Boolean)) {
    const [ref, symref, worktree] = row.split("\0");
    if (!ref || symref) continue;
    const kind = ref.startsWith("refs/heads/") ? "local" : "remote";
    const name = ref.slice(kind === "local" ? "refs/heads/".length : "refs/remotes/".length);
    const occupied = !!worktree && (await realpath(worktree).catch(() => worktree)) !== root;
    branches.push({ ref, name, kind, occupied });
  }
  return {
    branch,
    head,
    branches,
    checkout: createHash("sha256")
      .update(JSON.stringify([root, branch, head]))
      .digest("hex"),
  };
}

export async function changeBranch(
  root: string,
  input: GitBranchChange,
  validateBinding: () => Promise<void>,
): Promise<void> {
  if (
    !input ||
    typeof input.checkout !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.checkout) ||
    !input.target
  )
    throw new Error("git_invalid_branch");
  const before = await readBranches(root);
  if (before.checkout !== input.checkout) throw new Error("git_checkout_changed");
  const target = input.target;
  let args: string[];
  if (target.kind === "create") {
    const name = target.name;
    if (
      typeof name !== "string" ||
      !name ||
      name.length > 1024 ||
      name.startsWith("-") ||
      name.trim() !== name
    )
      throw new Error("git_invalid_branch");
    // Require a literal branch name; check-ref-format --branch otherwise expands @{-1}.
    const valid = await git(root, ["check-ref-format", "--branch", name]).catch(() => "");
    if (valid.trimEnd() !== name) throw new Error("git_invalid_branch");
    if (before.branches.some((b) => b.ref === "refs/heads/" + name) || before.branch === name)
      throw new Error("git_branch_exists");
    args = ["--create", name];
  } else if (target.kind === "local" || target.kind === "remote") {
    const branch = before.branches.find((b) => b.ref === target.ref && b.kind === target.kind);
    if (!branch) throw new Error("git_branch_missing");
    if (branch.occupied) throw new Error("git_branch_occupied");
    if (branch.kind === "local" && branch.name === before.branch) return;
    args = branch.kind === "local" ? ["--", branch.name] : ["--track=direct", "--", branch.ref];
  } else throw new Error("git_invalid_branch");
  if ((await readBranches(root)).checkout !== input.checkout)
    throw new Error("git_checkout_changed");
  await validateBinding();
  try {
    await gitWrite(root, [
      "switch",
      "--no-guess",
      "--no-recurse-submodules",
      "--no-overwrite-ignore",
      ...args,
    ]);
  } catch (error) {
    const detail = error instanceof GitCommandError ? error.stderr : "";
    if (
      /would be overwritten|local changes|untracked working tree files|needs merge|resolve your current index/i.test(
        detail,
      )
    )
      throw new Error("git_switch_changes");
    if (/already checked out|already used by worktree/i.test(detail))
      throw new Error("git_branch_occupied");
    if (/already exists/i.test(detail)) throw new Error("git_branch_exists");
    if (/\.lock.*File exists|Unable to create.*\.lock/i.test(detail))
      throw new Error("git_switch_busy");
    throw new Error("git_switch_failed");
  }
}
