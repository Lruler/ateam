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
