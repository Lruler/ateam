import type { ProjectRepository } from "@ateam/shared";

export interface GitWorktreeFile {
  key: string;
  area: "staged" | "unstaged" | "untracked" | "conflict";
  unsupportedEncoding?: boolean;
  path: string;
  oldPath?: string;
  status: string;
}
export interface GitWorktree {
  root: string;
  branch: string | null;
  head: string | null;
  files: GitWorktreeFile[];
}
export type GitPatch =
  | { kind: "patch"; text: string }
  | { kind: "binary" | "large" | "metadata" | "encoding" };
export interface GitBranch {
  ref: string;
  name: string;
  kind: "local" | "remote";
  occupied: boolean;
}
export interface GitBranches {
  checkout: string;
  branch: string | null;
  head: string | null;
  branches: GitBranch[];
}
export interface GitBranchChange {
  checkout: string;
  target: { kind: "local" | "remote"; ref: string } | { kind: "create"; name: string };
}
export type GitCommit = {
  id: string;
  parents: string[];
  at: number;
  author: string;
  committer: string;
  subject: string;
  refs: string[];
  tasks: string[];
};
export type GitHistory = { commits: GitCommit[]; more: boolean };
export type CommitProof = { id: string; refs: string[]; manual: boolean; executions: string[] };
export interface ProjectGitCapability {
  trace(project: string, id: string, change: string, reported: string[]): Promise<CommitProof[]>;
  associate(
    project: string,
    id: string,
    change: string,
    sha: string,
    attach: boolean,
  ): Promise<void>;
  history(project: string, id: string, offset: number, focus?: string): Promise<GitHistory>;
  commitDiff(project: string, id: string, oid: string, parent: string | null): Promise<string>;
  choose(project: string, existing?: ProjectRepository): Promise<ProjectRepository | null>;
  forget(project: string, id: string): Promise<void>;
  worktree(project: string, id: string): Promise<GitWorktree | null>;
  patch(project: string, id: string, fileKey: string): Promise<GitPatch>;
  branches(project: string, id: string): Promise<GitBranches>;
  switchBranch(project: string, id: string, change: GitBranchChange): Promise<void>;
}
