import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeishuOnboardingSnapshot, FeishuOnboardingTarget } from "@ateam/client";
import type { GuardedIpcRegistrar } from "./guarded-ipc.js";
import { registerFeishuOnboarding } from "./feishu-onboarding.js";
import type {
  FeishuBotInfo,
  FeishuCredentials,
  authorizeAgentBotPrivateChat,
  registerAgentBot,
} from "../../../../../integrations/feishu/onboarding.mjs";

const sdk = vi.hoisted(() => ({
  registerAgentBot: vi.fn<typeof registerAgentBot>(),
  authorizeAgentBotPrivateChat: vi.fn<typeof authorizeAgentBotPrivateChat>(),
  inspectAgentBot: vi.fn(),
  createPrivateChat: vi.fn(),
  startRegisteredRuntime: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../../../../../integrations/feishu/onboarding.mjs", () => ({
  registerAgentBot: sdk.registerAgentBot,
  authorizeAgentBotPrivateChat: sdk.authorizeAgentBotPrivateChat,
  inspectAgentBot: sdk.inspectAgentBot,
}));
vi.mock("../../../../../integrations/feishu/registered-runtime.mjs", () => ({
  createPrivateChat: sdk.createPrivateChat,
  startRegisteredRuntime: sdk.startRegisteredRuntime,
}));
const osStore = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn(async () => true),
  encryptStringAsync: vi.fn(async (text: string) => Buffer.from(text).map((b) => b ^ 0x9f)),
  decryptStringAsync: vi.fn(async (bytes: Buffer) => ({
    result: bytes.map((b) => b ^ 0x9f).toString(),
    shouldReEncrypt: false,
  })),
  isEncryptionAvailable: vi.fn(() => true),
  getSelectedStorageBackend: () => "mock_keychain",
  encryptString: vi.fn((text: string) => Buffer.from(text).map((b) => b ^ 0x9f)),
  decryptString: vi.fn((bytes: Buffer) => bytes.map((b) => b ^ 0x9f).toString()),
}));
vi.mock("electron", () => ({ safeStorage: osStore }));

const target = { workspaceId: "w", channelId: "c", agentId: "a" };
const credentials: FeishuCredentials = {
  appId: "cli_0123456789abcdef",
  appSecret: "fixture-secret-123",
  ownerOpenId: "ou_feishu_user",
  brand: "feishu",
};
const identity: FeishuBotInfo = {
  appId: credentials.appId,
  ownerOpenId: credentials.ownerOpenId,
  brand: "feishu",
  botName: "小蓝",
  botOpenId: "ou_bot",
  tenantKey: "tenant",
  brandingStatus: "accepted",
};
type Session = ReturnType<Parameters<typeof registerFeishuOnboarding>[2]>;
const alice = {
  userId: "alice",
  token: "fixture-ateam-token",
  scope: "local-account",
  origin: "http://127.0.0.1:4333",
};
let directory: string;
let user: Session;
let ownerId: string;
let systems: ReturnType<typeof registerFeishuOnboarding>[];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
function mockRegistration(pause?: Promise<void>) {
  sdk.registerAgentBot.mockImplementation(async (options) => {
    options.onQRCode({
      url: "https://open.feishu.cn/page/launcher?user_code=fixture",
      expiresAt: Date.now() + 30000,
    });
    if (pause)
      await Promise.race([
        pause,
        new Promise<void>((done) =>
          options.signal?.addEventListener("abort", () => done(), { once: true }),
        ),
      ]);
    options.signal?.throwIfAborted();
    await options.onCredentials?.(credentials);
    await options.onAuthorized({ ...identity, ...credentials });
    return identity;
  });
}
let directPairs: unknown[] = [];
function boot(selected: FeishuOnboardingTarget = target) {
  type Handler = (
    e: unknown,
    input: unknown,
  ) => FeishuOnboardingSnapshot | Promise<FeishuOnboardingSnapshot>;
  const handlers = new Map<string, Handler>();
  const ipc = {
    handle: (name: string, h: Handler) => handlers.set(name, h),
  } as unknown as GuardedIpcRegistrar;
  const request = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe(alice.origin);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + user?.token);
    let data: unknown;
    switch (url.pathname) {
      case "/api/agents/a":
        data = {
          agent: { id: "a", created_by_user_id: ownerId, name: "cli-slug", display_name: "小蓝" },
        };
        break;
      case "/api/conversations/c/members":
        data = { members: [{ kind: "agent", agent_id: "a" }] };
        break;
      case "/api/workspaces/w/channels":
        data = { channels: [{ id: "c", is_member: true }] };
        break;
      case "/api/direct-pairs":
        data = { direct_pairs: directPairs };
        break;
      default:
        throw Error("unexpected request");
    }
    return Response.json(data);
  });
  const system = registerFeishuOnboarding(ipc, directory, () => user, request);
  systems.push(system);
  system.attach();
  const invoke = async (action: string, extra = {}) =>
    handlers.get("feishu-onboarding:" + action)!(null, { ...selected, ...extra });
  async function expectState(status: FeishuOnboardingSnapshot["status"]) {
    await vi.waitFor(async () => expect((await invoke("status")).status).toBe(status), {
      interval: 5,
      timeout: 1000,
    });
    return invoke("status");
  }
  return { system, invoke, expectState };
}

beforeEach(() => {
  vi.clearAllMocks();
  osStore.isEncryptionAvailable.mockReturnValue(true);
  directory = mkdtempSync(join(tmpdir(), "ateam-feishu-ipc-"));
  user = alice;
  ownerId = alice.userId;
  directPairs = [];
  systems = [];
  sdk.inspectAgentBot.mockResolvedValue(identity);
  sdk.createPrivateChat.mockReset().mockResolvedValue("oc_private");
  sdk.startRegisteredRuntime.mockReset().mockReturnValue({ close: sdk.close });
  sdk.close.mockResolvedValue(undefined);
  mockRegistration();
});
afterEach(async () => {
  await Promise.all(systems.map((s) => s.stop()));
  rmSync(directory, { recursive: true, force: true });
});

describe("Ateam desktop Feishu onboarding", () => {
  it("denies binding another channel member’s agent before asking Feishu to create an app", async () => {
    ownerId = "bob";
    const { invoke, expectState } = boot();
    await invoke("start");
    await expectState("failed");
    expect(sdk.registerAgentBot).not.toHaveBeenCalled();
    expect(sdk.createPrivateChat).not.toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual([]);
  });
  it("keeps a pending scan cancellable and ignores cancellation for a different session", async () => {
    const gate = deferred();
    mockRegistration(gate.promise);
    const { invoke, expectState } = boot();
    await invoke("start");
    const waiting = await expectState("waiting");
    expect(waiting.verificationUrl).toContain("https://open.feishu.cn/");
    expect((await invoke("start")).sessionId).toBe(waiting.sessionId);
    expect((await invoke("cancel", { sessionId: "another" })).status).toBe("waiting");
    expect((await invoke("cancel", { sessionId: waiting.sessionId })).status).toBe("idle");
    gate.resolve();
    await expectState("idle");
    expect(sdk.createPrivateChat).not.toHaveBeenCalled();
  });
  it("stores grants only through the keychain, and reports connected only after WebSocket readiness", async () => {
    const h = boot();
    await h.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1), {
      interval: 5,
    });
    expect(sdk.registerAgentBot.mock.calls[0]![0].name).toBe("小蓝");
    expect((await h.invoke("status")).status).toBe("connecting");
    expect(sdk.createPrivateChat).toHaveBeenCalledTimes(1);
    const account = join(directory, readdirSync(directory)[0]!);
    const files = readdirSync(account);
    expect(files).toHaveLength(1);
    const filename = join(account, files[0]!);
    expect(filename).toMatch(/\.enc$/);
    const encrypted = readFileSync(filename);
    expect(encrypted.includes(credentials.appSecret)).toBe(false);
    expect(encrypted.includes(alice.token)).toBe(false);
    expect(statSync(filename).mode & 0o777).toBe(0o600);
    const data = JSON.parse(osStore.decryptString(encrypted));
    expect(data).toMatchObject({ ...credentials, chatId: "oc_private", agentId: "a" });
    expect(JSON.stringify(data)).not.toContain(alice.token);
    sdk.startRegisteredRuntime.mock.calls[0]![3]("connected");
    const state = await h.expectState("connected");
    expect(state.groupUrl).toContain("oc_private");
    expect(JSON.stringify(state)).not.toContain(credentials.appSecret);
    await h.system.stop();
    osStore.decryptString.mockClear();
    osStore.isEncryptionAvailable.mockClear();
    osStore.isAsyncEncryptionAvailable.mockClear();
    const recovered = boot();
    expect(await recovered.invoke("status")).toMatchObject({ status: "saved", hasBinding: true });
    expect(osStore.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(osStore.decryptString).not.toHaveBeenCalled();
    expect(osStore.isAsyncEncryptionAvailable).not.toHaveBeenCalled();
    expect(osStore.decryptStringAsync).not.toHaveBeenCalled();
    await recovered.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(2), {
      interval: 5,
    });
    expect(sdk.registerAgentBot).toHaveBeenCalledTimes(1);
    expect(sdk.createPrivateChat).toHaveBeenCalledTimes(1);
    expect((await recovered.invoke("status")).status).toBe("connecting");
    sdk.startRegisteredRuntime.mock.calls[1]![3]("connected");
    await recovered.expectState("connected");
  });
  it("keeps the UI responsive during unlock, deduplicates restores and retries only on request", async () => {
    const first = boot();
    await first.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1));
    await first.system.stop();
    const gate = deferred();
    osStore.decryptStringAsync.mockImplementationOnce(async () => {
      await gate.promise;
      throw Error("private OS detail");
    });
    const restored = boot();
    try {
      const a = await restored.invoke("start");
      expect(a).toMatchObject({ status: "connecting", hasBinding: true });
      expect((await restored.invoke("start")).sessionId).toBe(a.sessionId);
      await vi.waitFor(() => expect(osStore.decryptStringAsync).toHaveBeenCalledTimes(1));
      expect((await restored.invoke("status")).status).toBe("connecting");
    } finally {
      gate.resolve();
    }
    const failed = await restored.expectState("locked");
    expect(failed.hasBinding).toBe(true);
    expect(JSON.stringify(failed)).not.toContain("private OS detail");
    expect(osStore.decryptStringAsync).toHaveBeenCalledTimes(1);
    await restored.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(2));
    expect(sdk.registerAgentBot).toHaveBeenCalledTimes(1);
    expect(sdk.createPrivateChat).toHaveBeenCalledTimes(1);
    expect(osStore.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(osStore.decryptString).not.toHaveBeenCalled();
    expect(osStore.encryptString).not.toHaveBeenCalled();
  });
  it("restores only an explicitly enabled binding, and stops background access after opt-out", async () => {
    const first = boot();
    await first.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1));
    sdk.startRegisteredRuntime.mock.calls[0]![3]("connected");
    await first.invoke("auto-reconnect", { enabled: true });
    expect(await first.invoke("status")).toMatchObject({ autoReconnect: true });
    const account = join(directory, readdirSync(directory)[0]!);
    for (const file of readdirSync(account)) {
      const bytes = readFileSync(join(account, file));
      expect(bytes.includes(credentials.appSecret)).toBe(false);
      expect(bytes.includes(alice.token)).toBe(false);
      expect(bytes.includes(identity.botName)).toBe(false);
    }
    await first.system.stop();
    const next = boot();
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(2));
    sdk.startRegisteredRuntime.mock.calls[1]![3]("connected");
    await next.invoke("auto-reconnect", { enabled: false });
    expect((await next.invoke("status")).status).toBe("connected");
    await next.system.stop();
    expect((await boot().invoke("status")).status).toBe("saved");
    expect(osStore.decryptStringAsync).toHaveBeenCalledTimes(1);
  });
  it("discards an unlock completed after switching accounts", async () => {
    const first = boot();
    await first.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1));
    await first.system.stop();
    const gate = deferred();
    osStore.decryptStringAsync.mockImplementationOnce(async (bytes) => {
      await gate.promise;
      return { result: osStore.decryptString(bytes), shouldReEncrypt: false };
    });
    const resumed = boot();
    try {
      await resumed.invoke("start");
      await vi.waitFor(() => expect(osStore.decryptStringAsync).toHaveBeenCalledTimes(1));
      user = { ...alice, userId: "bob", token: "bob-token" };
      resumed.system.attach();
      expect((await resumed.invoke("status")).status).toBe("idle");
    } finally {
      gate.resolve();
    }
    await resumed.system.stop();
    expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1);
  });
  it("rechecks ownership before unlocking an opted-in binding", async () => {
    const first = boot();
    await first.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1));
    sdk.startRegisteredRuntime.mock.calls[0]![3]("connected");
    await first.invoke("auto-reconnect", { enabled: true });
    await first.system.stop();
    ownerId = "bob";
    const recovered = boot();
    await recovered.expectState("failed");
    expect(osStore.decryptStringAsync).not.toHaveBeenCalled();
    expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1);
  });
  it("isolates stored bindings and live sessions after switching Ateam account", async () => {
    const h = boot();
    await h.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1), {
      interval: 5,
    });
    sdk.startRegisteredRuntime.mock.calls[0]![3]("connected");
    user = { ...alice, userId: "bob", token: "bob-token" };
    await expect(h.invoke("status")).rejects.toThrow();
    h.system.attach();
    await h.expectState("idle");
    await vi.waitFor(() => expect(sdk.close).toHaveBeenCalledTimes(1), { interval: 5 });
    expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1);
    user = null;
    h.system.attach();
    await expect(h.invoke("start")).rejects.toThrow();
  });
  it("binds an Agent on its own through the viewer's direct pair, without a project channel", async () => {
    const solo = { workspaceId: null, channelId: null, agentId: "a" };
    directPairs = [
      {
        conversation_id: "dm-solo",
        read_only: false,
        counterpart: { status: "active", kind: "agent", id: "a", name: "cli-slug" },
      },
    ];
    const h = boot(solo);
    await h.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1), {
      interval: 5,
    });
    const runtime = sdk.startRegisteredRuntime.mock.calls[0]![0];
    expect(runtime).toMatchObject({ workspaceId: null, channelId: "dm-solo", agentId: "a" });
    expect(sdk.registerAgentBot.mock.calls[0]?.[0].personalChat).toBe(true);
    expect(sdk.createPrivateChat).toHaveBeenCalledTimes(1);
    sdk.startRegisteredRuntime.mock.calls[0]![3]("connected");
    const state = await h.expectState("connected");
    expect(state.groupUrl).toContain("oc_private");
    expect(state.privateChatUrl).toBe(
      "https://applink.feishu.cn/client/bot/open?appId=" + credentials.appId,
    );
    const account = join(directory, readdirSync(directory)[0]!);
    const stored = JSON.parse(
      osStore.decryptString(readFileSync(join(account, readdirSync(account)[0]!))),
    );
    expect(stored).toMatchObject({ workspaceId: null, channelId: null, dmChannelId: "dm-solo" });
  });
  it("upgrades a pre-existing Agent app in place and keeps its group connected during the scan", async () => {
    const solo = { workspaceId: null, channelId: null, agentId: "a" };
    directPairs = [
      {
        conversation_id: "dm-solo",
        read_only: false,
        counterpart: { status: "active", kind: "agent", id: "a" },
      },
    ];
    const h = boot(solo);
    await h.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1));
    await h.system.stop();
    const account = join(directory, readdirSync(directory)[0]!);
    const path = join(account, readdirSync(account)[0]!);
    const legacy = JSON.parse(osStore.decryptString(readFileSync(path)));
    delete legacy.privateChatAuthorized;
    writeFileSync(path, osStore.encryptString(JSON.stringify(legacy)));

    const recovered = boot(solo);
    await recovered.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(2));
    sdk.startRegisteredRuntime.mock.calls[1]![3]("connected");
    const connected = await recovered.expectState("connected");
    expect(connected).toMatchObject({ needsPrivateChatPermission: true });
    expect(connected.privateChatUrl).toBeUndefined();
    let gate = deferred();
    sdk.authorizeAgentBotPrivateChat.mockImplementation(async (_existing, options) => {
      options.onQRCode({
        url: "https://open.feishu.cn/page/launcher",
        expiresAt: Date.now() + 30_000,
      });
      await gate.promise;
      options.signal?.throwIfAborted();
      return credentials;
    });
    await recovered.invoke("start");
    const cancelled = await recovered.expectState("waiting");
    expect((await recovered.invoke("start")).sessionId).toBe(cancelled.sessionId);
    expect(sdk.close).toHaveBeenCalledTimes(1);
    expect((await recovered.invoke("cancel", { sessionId: cancelled.sessionId })).status).toBe(
      "connected",
    );
    gate.resolve();
    gate = deferred();
    await recovered.invoke("start");
    await recovered.expectState("waiting");
    expect(sdk.authorizeAgentBotPrivateChat.mock.calls.at(-1)?.[0].appId).toBe(legacy.appId);
    expect(sdk.close).toHaveBeenCalledTimes(1);
    directPairs = [
      {
        conversation_id: "dm-recreated",
        read_only: false,
        counterpart: { status: "active", kind: "agent", id: "a" },
      },
    ];
    gate.resolve();
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(3));
    expect(sdk.startRegisteredRuntime.mock.calls[2]![0].channelId).toBe("dm-recreated");
    sdk.startRegisteredRuntime.mock.calls[2]![3]("connected");
    const upgraded = await recovered.expectState("connected");
    expect(upgraded.groupUrl).toBe(connected.groupUrl);
    expect(upgraded.privateChatUrl).toContain(credentials.appId);
    expect(sdk.registerAgentBot).toHaveBeenCalledTimes(1);
    expect(sdk.createPrivateChat).toHaveBeenCalledTimes(1);
    expect(JSON.parse(osStore.decryptString(readFileSync(path)))).toMatchObject({
      appId: legacy.appId,
      chatId: legacy.chatId,
      privateChatAuthorized: true,
    });
  });
  it("refuses an Agent-level binding when the viewer has no writable direct pair with it", async () => {
    directPairs = [
      {
        conversation_id: "dm-readonly",
        read_only: true,
        counterpart: { status: "active", kind: "agent", id: "a" },
      },
      {
        conversation_id: "dm-other",
        read_only: false,
        counterpart: { status: "active", kind: "agent", id: "someone-else" },
      },
    ];
    const h = boot({ workspaceId: null, channelId: null, agentId: "a" });
    await h.invoke("start");
    const state = await h.expectState("failed");
    expect(state.message).toContain("私聊");
    expect(sdk.registerAgentBot).not.toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual([]);
  });
  it("retries partial registration using the same credentials and group request id after a lost create response", async () => {
    sdk.createPrivateChat.mockRejectedValueOnce(Error("lost response"));
    const h = boot();
    await h.invoke("start");
    await h.expectState("failed");
    const original = sdk.createPrivateChat.mock.calls[0]![0].groupRequestId;
    expect(original).toBeTruthy();
    await h.invoke("start");
    await vi.waitFor(() => expect(sdk.startRegisteredRuntime).toHaveBeenCalledTimes(1), {
      interval: 5,
    });
    expect(sdk.registerAgentBot).toHaveBeenCalledTimes(1);
    expect(sdk.createPrivateChat.mock.calls[1]![0].groupRequestId).toBe(original);
    sdk.startRegisteredRuntime.mock.calls[0]![3]("connected");
    await h.expectState("connected");
  });
});
