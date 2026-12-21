import type { ProjectRepository } from "@ateam/shared";

export interface ProjectFolderDraft {
  token: string;
  path: string;
  name: string;
  repositories: Array<{
    key: string;
    name: string;
    repository: ProjectRepository | null;
    branch: string | null;
    changedFiles: number | null;
  }>;
  truncated: boolean;
}

export type ProjectWorkspaceTarget = { repositoryId: string | null } | { executionId: string };

export interface LocalProjectWorkspace {
  projectId: string;
  id: string;
  root: string;
  folder: LocalWorkbenchFolder;
  agentAccess: boolean;
  activeRepositoryId: string | null;
  executionId: string | null;
  repositories: Array<{ id: string; name: string; root: string }>;
  executions: Array<{
    id: string;
    taskId: string | null;
    agentId: string;
    repositoryId: string | null;
    root: string;
    branch: string | null;
    base: string | null;
    startedAt: string;
  }>;
}

export interface LocalWorkbenchFolder {
  id: string;
  name: string;
  path: string;
}

export interface LocalWorkbenchEntry {
  name: string;
  kind: "directory" | "file";
}

export interface LocalWorkbenchDirectory {
  entries: LocalWorkbenchEntry[];
  truncated: boolean;
}

export type LocalWorkbenchFile = { kind: "bytes"; bytes: Uint8Array } | { kind: "size" };

export type LocalTerminalEvent =
  | { kind: "data"; id: string; sequence: number; data: string }
  | { kind: "exit"; id: string; exitCode: number };

export interface LocalWorkbenchCapability {
  chooseProjectFolder(project?: string): Promise<ProjectFolderDraft | null>;
  discardProjectFolder(token: string): void;
  adoptProjectFolder(
    project: string,
    token: string,
    keys: string[],
    agentAccess: boolean,
  ): Promise<void>;
  projectExecutions(project: string, id: string): Promise<LocalProjectWorkspace["executions"]>;
  projectFolderSummary(
    project: string,
  ): Promise<Pick<LocalProjectWorkspace, "id" | "root" | "agentAccess"> | null>;
  openProjectFolder(
    project: string,
    target?: ProjectWorkspaceTarget,
  ): Promise<LocalProjectWorkspace | null>;
  allowProjectAgent(project: string, id: string, allow: boolean): Promise<void>;
  forgetProjectFolder(project: string, id: string): Promise<void>;
  onFolderReleased(handler: (folderId: string) => void): () => void;
  chooseFolder(): Promise<LocalWorkbenchFolder | null>;
  releaseFolder(folderId: string): void;
  listDirectory(folderId: string, relativePath: string): Promise<LocalWorkbenchDirectory>;
  readFile(folderId: string, relativePath: string): Promise<LocalWorkbenchFile>;
  startTerminal(folderId: string, id: string, cols: number, rows: number): Promise<void>;
  writeTerminal(id: string, data: string): void;
  resizeTerminal(id: string, cols: number, rows: number): void;
  ackTerminal(id: string, sequence: number): void;
  closeTerminal(id: string): void;
  onTerminalEvent(handler: (event: LocalTerminalEvent) => void): () => void;
}
