import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  remoteOnly: false,
  localOnly: false,
  mount: vi.fn(),
  configure: vi.fn(),
}));
vi.mock("@ateam/app-ui", () => ({ mountApp: h.mount, configurePlatform: h.configure }));
vi.mock("../build-flags", () => ({
  get DESKTOP_REMOTE_ONLY() {
    return h.remoteOnly;
  },
  get DESKTOP_LOCAL_ONLY() {
    return h.localOnly;
  },
}));
vi.mock("./platform", () => ({ createDesktopPlatform: () => ({}) }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("document", { getElementById: () => ({}) });
  vi.stubGlobal("window", {
    ateam: { onFullScreenChange: vi.fn() },
    location: { reload: vi.fn() },
  });
});

it.each([
  { remoteOnly: false, localOnly: false },
  { remoteOnly: false, localOnly: true },
  { remoteOnly: true, localOnly: false },
])(
  "opens chat with the connection options for remoteOnly=$remoteOnly localOnly=$localOnly",
  async ({ remoteOnly, localOnly }) => {
    h.remoteOnly = remoteOnly;
    h.localOnly = localOnly;
    await import("./main");
    expect(h.mount).toHaveBeenCalledWith(
      {},
      { home: remoteOnly ? "/chat" : "/chat/home", showServerAddress: remoteOnly, localOnly },
    );
  },
);
