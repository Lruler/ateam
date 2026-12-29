import { createContext, useContext } from "react";

/** Product entry preferences belong to the app entry, not platform detection. */
export interface AppOptions {
  loginFirst?: boolean;
  /** Empty launch URL for this product. Explicit links retain their destination. */
  home?: "/work" | "/chat" | "/chat/home" | "/chat?entry=project";
  /** Remote-only products expose server switching before authentication. */
  showServerAddress?: boolean;
  /** Local-only desktop builds use a fixed, app-managed connection. */
  localOnly?: boolean;
}
export const AppOptionsContext = createContext<AppOptions>({});
export const useAppOptions = () => useContext(AppOptionsContext);
