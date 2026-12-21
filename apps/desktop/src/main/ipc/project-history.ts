import type { GitCommit, GitHistory } from "@ateam/client";
import { git, GitCommandError } from "./project-git-command";

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const pageSize = 100;
// NUL fields, including free-form subject and author. Never parse human-formatted git log.
const format =
  "%H%x00%P%x00%ct%x00%an%x00%cn%x00%s%x00%D%x00%(trailers:key=Ateam-Task,valueonly,separator=%x2C)";

export async function readHistory(
  root: string,
  offset: number,
  focus?: string,
): Promise<GitHistory> {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 2147483647 ||
    (focus !== undefined && !oid.test(focus))
  )
    throw Error("git_invalid_revision");
  const args = [
    "log",
    "--no-show-signature",
    "--no-color",
    "--topo-order",
    "-z",
    "--format=" + format,
    "--skip=" + offset,
    "--max-count=" + (pageSize + 1),
    ...(focus ? [focus] : ["--all"]),
    "--",
  ];
  const raw = await git(root, args);
  const fields = raw.split("\0");
  const commits: GitCommit[] = [];
  for (let i = 0; i + 7 < fields.length; i += 8) {
    const [id, parents, seconds, author, committer, subject, refs, tasks] = fields.slice(
      i,
      i + 8,
    ) as [string, string, string, string, string, string, string, string];
    if (!oid.test(id)) throw Error("git_invalid_revision");
    commits.push({
      id,
      parents: parents ? parents.split(" ") : [],
      at: Number(seconds) * 1000,
      author,
      committer,
      subject,
      refs: refs ? refs.split(", ") : [],
      tasks: tasks
        .split(",")
        .map((t) => t.trim())
        .filter((t) => /^[A-Za-z0-9_-]{12,64}$/.test(t)),
    });
  }
  return { commits: commits.slice(0, pageSize), more: commits.length > pageSize };
}

export async function readCommitDiff(root: string, id: string, parent: string | null) {
  if (!oid.test(id) || (parent !== null && !oid.test(parent))) throw Error("git_invalid_revision");
  const parents = (await git(root, ["rev-list", "--parents", "-1", id, "--"])).trim().split(" ");
  if (
    parents.shift() !== id ||
    (parent === null ? parents.length !== 0 : !parents.includes(parent))
  )
    throw Error("git_invalid_parent");
  const flags = [
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--submodule=short",
    "--patch",
  ];
  try {
    return await git(
      root,
      parent
        ? ["diff", ...flags, parent, id, "--"]
        : ["diff-tree", "--root", "--no-commit-id", "-r", ...flags, id, "--"],
    );
  } catch (e) {
    if (e instanceof GitCommandError && e.message === "git_too_large")
      throw Error("git_patch_too_large");
    throw e;
  }
}
