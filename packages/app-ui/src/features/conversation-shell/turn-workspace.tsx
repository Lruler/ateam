import { t } from "@/lib/i18n";
import { createContext, useContext } from "react";

export type TurnSelection = "latest" | number | { reply: string; agent: string };

export const TurnWorkspace = createContext<{
  room: string;
  visible: boolean;
  highlights: readonly string[];
  open: (selection: TurnSelection) => void;
  close: () => void;
} | null>(null);

export function useTurnWorkspace(room: string) {
  const workspace = useContext(TurnWorkspace);
  return workspace?.room === room ? workspace : null;
}

export function TurnSummaryButton({ room }: { room: string }) {
  const workspace = useTurnWorkspace(room);
  if (!workspace) return null;
  const label = t(workspace.visible ? "agents.closeSummary" : "agents.latestTurn");
  return (
    <button
      type="button"
      className="turn-sidebar-trigger focus-outline"
      aria-expanded={workspace.visible}
      aria-label={label}
      title={label}
      onClick={() => (workspace.visible ? workspace.close() : workspace.open("latest"))}
    >
      <span aria-hidden />
      <span>{t("agents.chatContext")}</span>
    </button>
  );
}
