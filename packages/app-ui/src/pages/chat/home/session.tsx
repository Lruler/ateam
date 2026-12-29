import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getPlatform } from "@/platform";
import { HomeConversation } from "./conversation";

const Session = createContext<HomeConversation | null | undefined>(undefined);
export const useHomeSession = () => useContext(Session);
export const useHomeEnabled = () => !!useHomeSession();

function lastAgent(viewer: string) {
  try {
    return localStorage.getItem("ateam.home.agent." + viewer);
  } catch {
    return null;
  }
}
export function rememberAgent(viewer: string, id: string) {
  try {
    localStorage.setItem("ateam.home.agent." + viewer, id);
  } catch {
    /* the conversation can run without preferences */
  }
}

export function HomeSessionProvider({
  viewer,
  mode,
  children,
}: {
  viewer: string;
  mode: "embedded" | "remote" | undefined;
  children: ReactNode;
}) {
  // The authenticated shell is keyed by viewer and remounted on server changes.
  const [chat] = useState(() => {
    const ask = getPlatform().temporaryChat;
    return ask
      ? new HomeConversation(ask, lastAgent(viewer), getPlatform().temporaryActions)
      : null;
  });
  useEffect(() => {
    if (!chat || mode !== "embedded") return;
    const unsubscribe = getPlatform().temporaryActions?.subscribe(chat.receive);
    return () => {
      unsubscribe?.();
      chat.end();
    };
  }, [mode, chat]);
  return (
    <Session.Provider value={mode === "embedded" ? chat : mode ? null : undefined}>
      {children}
    </Session.Provider>
  );
}
