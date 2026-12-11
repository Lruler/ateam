import type { ProjectRepository } from "@silverhand/shared";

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
export interface ProjectGitCapability {
  choose(project: string, existing?: ProjectRepository): Promise<ProjectRepository | null>;
  forget(project: string, id: string): Promise<void>;
  worktree(project: string, id: string): Promise<GitWorktree | null>;
  patch(project: string, id: string, fileKey: string): Promise<GitPatch>;
  branches(project: string, id: string): Promise<GitBranches>;
  switchBranch(project: string, id: string, change: GitBranchChange): Promise<void>;
}
