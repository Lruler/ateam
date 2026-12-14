import type { DesktopBridge } from "./contract.js";
declare global {
  interface Window {
    ateam: DesktopBridge;
  }
}
export {};
