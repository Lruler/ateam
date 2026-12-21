import { createHash, randomUUID } from "node:crypto";
import {
  readdir,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
  rm,
  stat,
  lstat,
} from "node:fs/promises";
import path from "node:path";
import { ProjectRepositorySchema, type ProjectRepository } from "@ateam/shared";
import type {
  GitWorktreeFile,
  GitPatch,
  GitWorktree,
  GitBranches,
  GitBranchChange,
} from "@ateam/client";
import { git, gitBytes, utf8 } from "./project-git-command";
import { readBranches, changeBranch } from "./project-git-branches";
import { readHistory, readCommitDiff } from "./project-history";
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

async function fingerprints(root: string) {
  const gitDir = (await git(root, ["rev-parse", "--absolute-git-dir"])).trimEnd();
  const entries = await Promise.all([root, gitDir].map((dir) => stat(dir, { bigint: true })));
  return entries.map((s) => s.dev + "-" + s.ino).join("/");
}
function repositoryUrl(origin: string): string | null {
  if (!origin) return null;
  const scp = /^(?:[\w.-]+@)?([\w.-]+):([^/].*)$/.exec(origin);
  try {
    const remote =
      scp && !origin.includes("://")
        ? new URL("https://" + scp[1] + "/" + scp[2])
        : new URL(origin);
    if (!["http:", "https:", "ssh:", "git:"].includes(remote.protocol) || !remote.hostname)
      return null;
    const http = remote.protocol === "http:" || remote.protocol === "https:";
    // Publish a browsable identity. Credentials, fragments, query and SSH user stay on the device.
    return (
      (http ? remote.protocol : "https:") +
      "//" +
      (http ? remote.host : remote.hostname) +
      remote.pathname.replace(/\.git\/?$/i, "").replace(/\/$/, "")
    );
  } catch {
    return null;
  }
}
function filename(raw: Buffer) {
  try {
    return { text: utf8(raw), valid: true };
  } catch {
    return {
      text: [...raw]
        .map((b) =>
          b >= 32 && b < 127 && b !== 92
            ? String.fromCharCode(b)
            : "\\x" + b.toString(16).padStart(2, "0"),
        )
        .join(""),
      valid: false,
    };
  }
}

async function changedFiles(root: string): Promise<GitWorktreeFile[]> {
  const bytes = await gitBytes(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
    "--renames",
  ]);
  let offset = 0;
  const next = () => {
    const end = bytes.indexOf(0, offset);
    if (end < 0) throw new Error("git_read_failed");
    const value = bytes.subarray(offset, end);
    offset = end + 1;
    return value;
  };
  const files: GitWorktreeFile[] = [];
  while (offset < bytes.length) {
    const entry = next();
    if (entry.length < 4 || entry[2] !== 32) throw new Error("git_read_failed");
    const xy = entry.subarray(0, 2).toString("ascii"),
      raw = entry.subarray(3),
      target = filename(raw);
    // In porcelain -z the destination precedes the original name.
    const old = /[RC]/.test(xy) ? filename(next()) : null;
    const add = (area: GitWorktreeFile["area"], status: string) =>
      files.push({
        key: area + ":" + raw.toString("base64url"),
        area,
        status,
        path: target.text,
        ...(old && (status === "R" || status === "C") ? { oldPath: old.text } : {}),
        ...(!target.valid || (old && !old.valid) ? { unsupportedEncoding: true } : {}),
      });
    if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(xy)) add("conflict", "U");
    else if (xy === "??") add("untracked", "?");
    else {
      if (xy[0] !== " ") add("staged", xy[0]!);
      if (xy[1] !== " ") add("unstaged", xy[1]!);
    }
  }
  const order = { conflict: 0, staged: 1, unstaged: 2, untracked: 3 };
  return files.sort((a, b) => order[a.area] - order[b.area] || a.path.localeCompare(b.path));
}

// Read-only inspection is also used before a new project has an ID.
export async function inspectChosenRepository(
  chosenPath: string,
  existing?: ProjectRepository,
  known: ProjectRepository[] = [],
) {
  let root: string;
  try {
    root = await realpath((await git(chosenPath, ["rev-parse", "--show-toplevel"])).trimEnd());
  } catch {
    throw new Error("git_not_repo");
  }
  if ((await realpath(chosenPath)) !== root) throw new Error("git_choose_root");
  const remote = repositoryUrl(
    (await git(root, ["config", "--get", "remote.origin.url"]).catch(() => "")).trim(),
  );
  const rootCommit = remote
    ? null
    : (
        await git(root, ["rev-list", "--max-parents=0", "--max-count=1", "HEAD"]).catch(() => "")
      ).trim();
  if (!remote && !oid.test(rootCommit || "")) throw new Error("git_empty");
  existing ??= known.find((item) =>
    remote ? item.url === remote : item.root_commit === rootCommit,
  );
  const repo = existing
    ? ProjectRepositorySchema.parse(existing)
    : { id: randomUUID(), name: path.basename(root), url: remote, root_commit: rootCommit };
  if (
    existing &&
    (repo.url ? repo.url !== remote : !repo.root_commit || repo.root_commit !== rootCommit)
  )
    throw new Error("git_wrong_repo");
  return { root, repo: ProjectRepositorySchema.parse(repo) };
}
export async function inspectCheckout(root: string) {
  const [branch, changed] = await Promise.all([
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])
      .then((v) => v.trimEnd())
      .catch(() => null),
    changedFiles(root)
      .then((files) => new Set(files.map((file) => file.path)).size)
      .catch(() => null),
  ]);
  return { branch, changedFiles: changed };
}

export class ProjectGit {
  private associations(scope: string, project: string, id: string, change: string) {
    if (typeof change !== "string" || !change || change.length > 256)
      throw Error("git_invalid_change");
    return (
      this.file(scope, project, id) +
      "." +
      createHash("sha256").update(change).digest("hex") +
      ".links"
    );
  }
  async associate(
    scope: string,
    project: string,
    id: string,
    change: string,
    sha: string,
    attach: boolean,
  ) {
    const root = await this.local(scope, project, id);
    if (!root || typeof sha !== "string" || !oid.test(sha) || typeof attach !== "boolean")
      throw Error("git_invalid_revision");
    const folder = this.associations(scope, project, id, change);
    if (!attach) return rm(path.join(folder, sha), { force: true });
    if ((await git(root, ["cat-file", "-t", sha])).trim() !== "commit")
      throw Error("git_invalid_revision");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(path.join(folder, sha), "", { mode: 0o600, flag: "a" });
  }
  async trace(
    scope: string,
    project: string,
    id: string,
    change: string,
    reported: string[],
    executions: {
      repositoryId: string | null;
      taskId: string | null;
      branch: string | null;
      base: string | null;
    }[],
  ) {
    const root = await this.local(scope, project, id);
    if (
      !root ||
      !Array.isArray(reported) ||
      reported.length > 64 ||
      reported.some((s) => typeof s !== "string" || !oid.test(s))
    )
      throw Error("git_invalid_revision");
    const manual: string[] = await readdir(this.associations(scope, project, id, change)).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return [];
        throw e;
      },
    );
    const selected = [...new Set([...manual.filter((v) => oid.test(v)), ...reported])].slice(
      0,
      128,
    );
    const result: import("@ateam/client").CommitProof[] = [];
    // Only explicit report hashes or manual links are looked up. An arbitrary
    // 40-character string may designate a blob, not a commit.
    for (const sha of selected) {
      const type = await git(root, ["cat-file", "-t", sha]).catch(() => "");
      if (type.trim() !== "commit") continue;
      const refs = (
        await git(root, [
          "for-each-ref",
          "--count=128",
          "--contains=" + sha,
          "--format=%(refname)",
          "refs/heads",
          "refs/remotes",
          "refs/tags",
        ])
      )
        .trim()
        .split("\n")
        .filter(Boolean);
      const verified = executions.filter(
        (e) =>
          e.taskId &&
          e.repositoryId === id &&
          e.base &&
          e.base !== sha &&
          e.branch?.startsWith("ateam/") &&
          refs.includes("refs/heads/" + e.branch),
      );
      const tasks: string[] = [];
      for (const base of new Set(verified.map((e) => e.base!))) {
        if (
          oid.test(base) &&
          (await git(root, ["merge-base", "--is-ancestor", base, sha]).then(
            () => true,
            () => false,
          ))
        )
          tasks.push(...verified.filter((e) => e.base === base).map((e) => e.taskId!));
      }
      result.push({ id: sha, refs, manual: manual.includes(sha), executions: [...new Set(tasks)] });
    }
    return result;
  }
  async history(scope: string, project: string, id: string, offset: number, focus?: string) {
    const root = await this.local(scope, project, id);
    if (!root) throw Error("git_unlinked");
    return readHistory(root, offset, focus);
  }
  async commitDiff(scope: string, project: string, id: string, oid: string, parent: string | null) {
    const root = await this.local(scope, project, id);
    if (!root) throw Error("git_unlinked");
    return readCommitDiff(root, oid, parent);
  }
  private readonly switching = new Set<string>();
  constructor(private readonly directory: string) {}
  private file(scope: string, project: string, id: string) {
    if (
      !scope ||
      typeof project !== "string" ||
      !project ||
      project.length > 256 ||
      !/^[\da-f-]{36}$/i.test(id)
    )
      throw new Error("git_invalid_binding");
    const key = createHash("sha256")
      .update(JSON.stringify([scope, project, id]))
      .digest("hex");
    return path.join(this.directory, key + ".json");
  }
  private async local(scope: string, project: string, id: string) {
    let raw;
    try {
      raw = await readFile(this.file(scope, project, id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const record = JSON.parse(raw) as { root: string; identity: string };
    try {
      const actual = await realpath(record.root);
      if (
        actual !== record.root ||
        (await git(actual, ["rev-parse", "--show-toplevel"])).trimEnd() !== actual
      )
        return null;
      if ((await fingerprints(actual)) !== record.identity) return null;
      return actual;
    } catch {
      return null;
    }
  }

  async forget(scope: string, project: string, id: string) {
    await rm(this.file(scope, project, id), { force: true });
  }

  // Only the native directory chooser supplies chosenPath. No renderer IPC accepts a local path.
  async bindChosen(
    scope: string,
    project: string,
    chosenPath: string,
    existing?: ProjectRepository,
    known: ProjectRepository[] = [],
  ): Promise<ProjectRepository> {
    const { root, repo } = await inspectChosenRepository(chosenPath, existing, known);
    const file = this.file(scope, project, repo.id),
      tmp = file + "." + randomUUID();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(tmp, JSON.stringify({ root, identity: await fingerprints(root) }), {
      mode: 0o600,
    });
    await rename(tmp, file);
    return repo;
  }

  async worktree(scope: string, project: string, id: string): Promise<GitWorktree | null> {
    const root = await this.local(scope, project, id);
    if (!root) return null;
    const [branch, head, files] = await Promise.all([
      git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])
        .then((v) => v.trimEnd())
        .catch(() => null),
      git(root, ["rev-parse", "--verify", "HEAD"])
        .then((v) => v.trim())
        .catch(() => null),
      changedFiles(root),
    ]);
    return { root, branch, head, files };
  }

  async branches(scope: string, project: string, id: string): Promise<GitBranches> {
    const root = await this.local(scope, project, id);
    if (!root) throw new Error("git_unlinked");
    return readBranches(root);
  }

  async switchBranch(
    scope: string,
    project: string,
    id: string,
    change: GitBranchChange,
    recheckAccess?: () => Promise<void>,
  ): Promise<void> {
    const root = await this.local(scope, project, id);
    if (!root) throw new Error("git_unlinked");
    if (this.switching.has(root)) throw new Error("git_switch_busy");
    this.switching.add(root);
    try {
      await changeBranch(root, change, async () => {
        if ((await this.local(scope, project, id)) !== root)
          throw new Error("git_checkout_changed");
        await recheckAccess?.();
      });
    } finally {
      this.switching.delete(root);
    }
  }

  async patch(scope: string, project: string, id: string, fileKey: string): Promise<GitPatch> {
    const root = await this.local(scope, project, id);
    if (!root) throw new Error("git_unlinked");
    // Only paths that Git currently reports as changed may be read through this IPC.
    const file = (await changedFiles(root)).find((f) => f.key === fileKey);
    if (!file) return { kind: "metadata" };
    if (file.unsupportedEncoding) return { kind: "encoding" };
    const paths = [file.oldPath, file.path].filter((p): p is string => !!p);
    if (
      paths.some(
        (p) =>
          p.length > 4096 ||
          p.includes("\0") ||
          path.isAbsolute(p) ||
          p.split(/[\\/]/).includes(".."),
      )
    )
      throw new Error("git_invalid_path");
    try {
      const options = [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--no-relative",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--find-renames",
        "--unified=3",
        "--submodule=short",
      ];
      let args: string[];
      if (file.area === "untracked") {
        const full = path.join(root, file.path);
        const parent = await realpath(path.dirname(full));
        if (parent !== root && !parent.startsWith(root + path.sep))
          throw new Error("git_invalid_path");
        const info = await lstat(full);
        if (!info.isFile() && !info.isSymbolicLink()) return { kind: "metadata" };
        if (info.size > 512 * 1024) return { kind: "large" };
        args = [
          ...options,
          "--no-index",
          "--",
          process.platform === "win32" ? "NUL" : "/dev/null",
          file.path,
        ];
      } else {
        args = [
          ...options,
          ...(file.area === "staged" ? ["--cached"] : file.area === "conflict" ? ["HEAD"] : []),
          "--",
          ...paths,
        ];
      }
      const text = await git(root, args, 512 * 1024, file.area === "untracked");
      if (/^Binary files .* differ$/m.test(text) || /^GIT binary patch$/m.test(text))
        return { kind: "binary" };
      if (!/^@@ /m.test(text)) return { kind: "metadata" };
      if (text.split("\n").length > 5000) return { kind: "large" };
      return { kind: "patch", text };
    } catch (e) {
      if (e instanceof Error && e.message === "git_too_large") return { kind: "large" };
      if (e instanceof Error && e.message === "git_encoding") return { kind: "encoding" };
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "metadata" };
      throw e;
    }
  }
}
