import { createContext, useContext } from "react";

export const CollaborationWorkspaceContext = createContext<{
  sourceId: string | null;
  slot: HTMLElement | null;
  open: (id: string) => void;
  close: () => void;
  closeTask: () => boolean;
  revealRoute: (kind: "task" | "thread", target: string) => void;
} | null>(null);

export const useCollaborationWorkspace = () => useContext(CollaborationWorkspaceContext);
