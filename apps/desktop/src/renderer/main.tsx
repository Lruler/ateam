import { configurePlatform, mountApp } from "@ateam/app-ui";
import { DESKTOP_LOCAL_ONLY, DESKTOP_REMOTE_ONLY } from "../build-flags";
import { createDesktopPlatform } from "./platform";

const root = document.getElementById("root");
if (!root) throw new Error("root element missing");
window.ateam.onFullScreenChange((fullScreen) => {
  if (fullScreen) document.documentElement.dataset["windowControls"] = "hidden";
  else delete document.documentElement.dataset["windowControls"];
});
configurePlatform(createDesktopPlatform(window.ateam, () => window.location.reload()));
mountApp(root, {
  home: DESKTOP_REMOTE_ONLY ? "/chat" : "/chat/home",
  showServerAddress: DESKTOP_REMOTE_ONLY,
  localOnly: DESKTOP_LOCAL_ONLY,
});
