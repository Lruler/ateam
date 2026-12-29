import { safeStorage } from "electron";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { FeishuOnboardingSnapshot, FeishuOnboardingTarget } from "@ateam/client";
import {
  authorizeAgentBotPrivateChat,
  inspectAgentBot,
  registerAgentBot,
  type FeishuBotInfo,
  type FeishuCredentials,
} from "../../../../../integrations/feishu/onboarding.mjs";
import {
  createPrivateChat,
  startRegisteredRuntime,
} from "../../../../../integrations/feishu/registered-runtime.mjs";
import type { GuardedIpcRegistrar } from "./guarded-ipc.js";

type Target = FeishuOnboardingTarget;
type Snapshot = FeishuOnboardingSnapshot;
type Session = { userId: string; scope: string; origin: string; token: string };
type Stored = Target &
  FeishuCredentials & {
    name: string;
    groupRequestId: string;
    avatarData?: string;
    info?: FeishuBotInfo;
    chatId?: string;
    /** Ateam direct-pair conversation resolved for an Agent-level binding. */
    dmChannelId?: string;
    privateChatAuthorized?: boolean;
  };
type PrivateChatAuthorization = {
  controller: AbortController;
  state?: Snapshot;
  task?: Promise<void>;
};
type Operation = {
  controller: AbortController;
  state: Snapshot;
  saved: boolean;
  autoReconnect: boolean;
  record?: Stored;
  runtime?: { close(): Promise<void> };
  task?: Promise<void>;
  privateAuthorization?: PrivateChatAuthorization;
};
const validId = /^[a-zA-Z0-9_-]{1,128}$/;
// Application-owned refusals are safe to show; SDK errors may carry request metadata.
class Refusal extends Error {}
class StorageUnavailable extends Error {}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function snapshotFor(op: Operation): Snapshot {
  return (
    op.privateAuthorization?.state ?? {
      ...op.state,
      hasBinding: op.saved,
      autoReconnect: op.autoReconnect,
    }
  );
}
function coordinates(input: Target): Target {
  if (!input || typeof input.agentId !== "string" || !validId.test(input.agentId))
    throw new Error("请选择有效的 Agent");
  const { workspaceId, channelId } = input;
  if (workspaceId === null && channelId === null)
    return { workspaceId: null, channelId: null, agentId: input.agentId };
  if (
    typeof workspaceId !== "string" ||
    typeof channelId !== "string" ||
    !validId.test(workspaceId) ||
    !validId.test(channelId)
  )
    throw new Error("请选择有效的项目群聊和 Agent");
  return { workspaceId, channelId, agentId: input.agentId };
}

function validateAvatar(img: unknown): asserts img is Uint8Array | undefined {
  if (img === undefined) return;
  if (
    !(img instanceof Uint8Array) ||
    img.length < 24 ||
    img.length > 512 * 1024 ||
    !Buffer.from(img.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    Buffer.from(img.subarray(16, 20)).readUInt32BE(0) !== 256 ||
    Buffer.from(img.subarray(20, 24)).readUInt32BE(0) !== 256
  )
    throw new Error("请选择有效的 Ateam 头像");
}

export function registerFeishuOnboarding(
  ipc: GuardedIpcRegistrar,
  directory: string,
  session: () => Session | null,
  backendRequest: (input: string | URL, init?: RequestInit) => Promise<Response>,
) {
  const live = new Map<string, Operation>();
  let active: Session | null = null;
  let stopping: Promise<void> = Promise.resolve();
  const accountDir = (s: Session) => join(directory, hash(JSON.stringify([s.scope, s.userId])));
  const keyFor = (target: Target) => hash(JSON.stringify(coordinates(target)));
  function requireSession() {
    const current = session();
    if (
      !current ||
      current.token !== active?.token ||
      current.scope !== active.scope ||
      current.userId !== active.userId
    )
      throw new Error("请在 Ateam 登录后接入飞书");
    return current;
  }
  function ensureCurrent(s: Session, op?: Operation) {
    const current = requireSession();
    if (
      op?.controller.signal.aborted ||
      s.token !== current.token ||
      s.origin !== current.origin ||
      s.scope !== current.scope
    )
      throw new Error("本次接入会话已结束");
  }
  // Never surface OS errors or ciphertext to the renderer. No plaintext fallback.
  async function keychain<T>(work: () => Promise<T>): Promise<T> {
    try {
      if (
        !(await safeStorage.isAsyncEncryptionAvailable()) ||
        (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
      )
        throw new StorageUnavailable();
      return await work();
    } catch {
      throw new StorageUnavailable();
    }
  }
  // Only a user opt-in writes this marker. Store routing IDs, never bot secrets or names.
  const preferenceFile = (s: Session, key: string) => join(accountDir(s), key + ".auto");
  const bindingFile = (s: Session, key: string) => join(accountDir(s), key + ".enc");
  async function load(s: Session, key: string, op: Operation): Promise<Stored> {
    const record = await keychain(async () => {
      ensureCurrent(s, op);
      const { result } = await safeStorage.decryptStringAsync(readFileSync(bindingFile(s, key)));
      const saved = JSON.parse(result) as Stored;
      if (keyFor(saved) !== key) throw new StorageUnavailable();
      return saved;
    });
    ensureCurrent(s, op);
    return record;
  }
  async function save(s: Session, op: Operation, record: Stored, signal?: AbortSignal) {
    ensureCurrent(s, op);
    const encrypted = await keychain(() => {
      ensureCurrent(s, op);
      signal?.throwIfAborted();
      return safeStorage.encryptStringAsync(JSON.stringify(record));
    });
    // The account or scan may have changed while the system asked for permission.
    ensureCurrent(s, op);
    signal?.throwIfAborted();
    const dir = accountDir(s);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = bindingFile(s, keyFor(record));
    const temp = file + "." + randomUUID();
    writeFileSync(temp, encrypted, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
    op.record = record;
    op.saved = true;
  }
  async function verify(s: Session, target: Target, op: Operation) {
    const get = async (path: string) => {
      ensureCurrent(s, op);
      const r = await backendRequest(s.origin + path, {
        headers: { authorization: "Bearer " + s.token },
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) throw new Error("无法访问所选 Ateam 群聊或 Agent");
      return r.json();
    };
    const agentInfo = await get("/api/agents/" + target.agentId);
    const agent = agentInfo?.agent;
    if (agent?.id !== target.agentId || agent.created_by_user_id !== s.userId)
      throw new Refusal("请选择自己拥有的 Agent");
    if (target.workspaceId === null) {
      // An Agent-level binding talks to the Agent through its own direct pair.
      const pairs = await get("/api/direct-pairs");
      const pair = pairs?.direct_pairs?.find(
        (item: {
          conversation_id: string;
          read_only: boolean;
          counterpart: { status: string; kind: string; id: string };
        }) =>
          item.counterpart?.status === "active" &&
          item.counterpart.kind === "agent" &&
          item.counterpart.id === target.agentId &&
          !item.read_only,
      );
      if (typeof pair?.conversation_id !== "string" || !validId.test(pair.conversation_id))
        throw new Refusal("请先在 Ateam 中打开与该 Agent 的私聊");
      ensureCurrent(s, op);
      return {
        name: String(agent.display_name || agent.name),
        dmChannelId: pair.conversation_id,
      };
    }
    const [roster, project] = await Promise.all([
      get("/api/conversations/" + target.channelId + "/members"),
      get("/api/workspaces/" + target.workspaceId + "/channels"),
    ]);
    if (
      !project?.channels?.some(
        (c: { id: string; is_member: boolean; closed_at?: number; archived_at?: number }) =>
          c.id === target.channelId && c.is_member && c.closed_at == null && c.archived_at == null,
      ) ||
      !roster?.members?.some(
        (m: { kind: string; agent_id: string }) =>
          m.kind === "agent" && m.agent_id === target.agentId,
      )
    )
      throw new Refusal("请选择自己拥有、且已加入该群聊的 Agent");
    ensureCurrent(s, op);
    return { name: String(agent.display_name || agent.name) };
  }
  function profile(record: Stored) {
    return {
      name: record.name,
      avatarPng: record.avatarData ? Buffer.from(record.avatarData, "base64") : undefined,
    };
  }
  async function activate(s: Session, op: Operation, record: Stored) {
    ensureCurrent(s, op);
    op.state = { status: "connecting", sessionId: op.state.sessionId, hasBinding: true };
    if (!record.info) {
      record.info = await inspectAgentBot(record, profile(record), {
        signal: op.controller.signal,
      });
      await save(s, op, record);
    }
    ensureCurrent(s, op);
    const identity = { ...record, ...record.info };
    if (!record.chatId) {
      record.chatId = await createPrivateChat(identity, record.name);
      record.avatarData = undefined;
      await save(s, op, record);
    }
    const { chatId } = record;
    if (!chatId || !/^oc_[a-zA-Z0-9_-]+$/.test(chatId)) throw new Error("飞书未返回有效群聊");
    const channelId = record.channelId ?? record.dmChannelId;
    if (!channelId) throw new Refusal("请先在 Ateam 中打开与该 Agent 的私聊");
    const personal = record.workspaceId === null;
    const privateChatUrl =
      personal && record.privateChatAuthorized
        ? (record.brand === "lark"
            ? "https://applink.larksuite.com"
            : "https://applink.feishu.cn") +
          "/client/bot/open?appId=" +
          encodeURIComponent(record.appId)
        : undefined;
    ensureCurrent(s, op);
    const runtime = await startRegisteredRuntime(
      { ...identity, chatId, channelId },
      { ...s, assertCurrent: () => ensureCurrent(s, op), request: backendRequest },
      join(accountDir(s), hash(keyFor(record) + record.appId) + ".sqlite"),
      (state, message?: string) => {
        if (op.controller.signal.aborted) return;
        op.state = {
          sessionId: op.state.sessionId,
          hasBinding: true,
          status: state,
          groupUrl:
            "https://applink.feishu.cn/client/chat/open?openChatId=" + encodeURIComponent(chatId),
          privateChatUrl,
          needsPrivateChatPermission: personal && !record.privateChatAuthorized,
          ...(state === "failed" && { message: "飞书消息连接中断，请重试。" }),
          ...(message && { message }),
        };
      },
    );
    if (op.controller.signal.aborted) await runtime.close();
    else op.runtime = runtime;
  }
  function upgradePrivateChat(s: Session, op: Operation, record: Stored): Snapshot {
    const pending = op.privateAuthorization?.state;
    if (pending?.status === "waiting" || pending?.status === "connecting") return pending;
    const sessionId = randomUUID();
    const base = {
      sessionId,
      hasBinding: true,
      needsPrivateChatPermission: true,
      groupUrl: op.state.groupUrl,
    };
    const authorization: PrivateChatAuthorization = { controller: new AbortController() };
    const signal = AbortSignal.any([op.controller.signal, authorization.controller.signal]);
    const connecting: Snapshot = { ...base, status: "connecting" };
    authorization.state = connecting;
    op.privateAuthorization = authorization;
    authorization.task = (async () => {
      await verify(s, record, op);
      const credentials = await authorizeAgentBotPrivateChat(record, {
        signal,
        onQRCode: ({ url, expiresAt }) => {
          ensureCurrent(s, op);
          signal.throwIfAborted();
          authorization.state = { ...base, status: "waiting", verificationUrl: url, expiresAt };
        },
      });
      const { dmChannelId } = await verify(s, record, op);
      ensureCurrent(s, op);
      signal.throwIfAborted();
      const updated = { ...record, ...credentials, dmChannelId, privateChatAuthorized: true };
      await save(s, op, updated, signal);
      authorization.state = undefined;
      op.state = { status: "connecting", sessionId: op.state.sessionId, hasBinding: true };
      await op.runtime?.close();
      await activate(s, op, updated);
    })()
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (op.record?.privateChatAuthorized) {
          op.state = { status: "failed", sessionId: op.state.sessionId, hasBinding: true };
        } else {
          const expired = error instanceof Error && error.message.includes("二维码已过期");
          authorization.state = { ...base, status: expired ? "expired" : "failed" };
        }
      })
      .finally(() => {
        if (op.privateAuthorization === authorization && !authorization.state)
          op.privateAuthorization = undefined;
      });
    return connecting;
  }
  function run(s: Session, target: Target, avatar?: Uint8Array) {
    const key = keyFor(target);
    const saved = existsSync(bindingFile(s, key));
    const op: Operation = {
      controller: new AbortController(),
      state: { status: "connecting", sessionId: randomUUID() },
      saved,
      autoReconnect: saved && existsSync(preferenceFile(s, key)),
    };
    live.set(key, op);
    op.task = (async () => {
      await stopping;
      const { name, dmChannelId } = await verify(s, target, op);
      ensureCurrent(s, op);
      if (saved) {
        const resume = await load(s, key, op);
        op.record = resume;
        // A re-created direct pair gets a new conversation id; follow the current one.
        if (dmChannelId && resume.dmChannelId !== dmChannelId) {
          resume.dmChannelId = dmChannelId;
          await save(s, op, resume);
        }
        return activate(s, op, resume);
      }
      await keychain(async () => {});
      ensureCurrent(s, op);
      await registerAgentBot({
        name,
        avatarPng: avatar,
        personalChat: target.workspaceId === null,
        signal: op.controller.signal,
        onQRCode: ({ url, expiresAt }) => {
          ensureCurrent(s, op);
          op.state = {
            status: "waiting",
            verificationUrl: url,
            expiresAt,
            sessionId: op.state.sessionId,
          };
        },
        onCredentials: async (credentials) => {
          await save(s, op, {
            ...coordinates(target),
            ...credentials,
            name,
            privateChatAuthorized: target.workspaceId === null,
            groupRequestId: randomUUID(),
            avatarData: avatar && Buffer.from(avatar).toString("base64"),
            ...(dmChannelId && { dmChannelId }),
          });
          op.state = { status: "connecting", sessionId: op.state.sessionId };
        },
        onAuthorized: async (identity) => {
          if (!op.record) throw new Error("授权资料未保存");
          const { appSecret: _secret, ...info } = identity;
          await save(s, op, { ...op.record, info });
          await activate(s, op, op.record);
        },
      });
    })().catch((error: unknown) => {
      if (op.controller.signal.aborted) return;
      // SDK errors may contain HTTP request metadata; return only application-owned messages.
      const expired = error instanceof Error && error.message.includes("二维码已过期");
      const message =
        error instanceof Refusal
          ? error.message
          : expired
            ? "二维码已过期，请重新获取。"
            : op.record
              ? "飞书授权已保存。请确认应用已发布并具备建群与消息权限，然后重试。"
              : "接入未完成。请确认网络、系统钥匙串及 Agent 的群聊权限，然后重试。";
      op.state = {
        status: error instanceof StorageUnavailable ? "locked" : expired ? "expired" : "failed",
        message,
        sessionId: op.state.sessionId,
        hasBinding: op.saved,
      };
    });
    return op;
  }
  function stopAll() {
    const previous = [...live.values()];
    live.clear();
    active = null;
    for (const op of previous) op.controller.abort();
    stopping = Promise.allSettled([
      stopping,
      ...previous.map(async (op) => {
        await op.runtime?.close();
        await op.task;
        await op.privateAuthorization?.task;
      }),
    ]).then(() => {});
    return stopping;
  }
  async function restoreOptedIn(s: Session) {
    await stopping;
    if (s !== active) return;
    const dir = accountDir(s);
    if (!existsSync(dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const file of entries) {
      if (s !== active) return;
      if (!/^[\da-f]{64}\.auto$/.test(file)) continue;
      try {
        const key = file.slice(0, -5);
        if (live.has(key) || !existsSync(bindingFile(s, key))) continue;
        const target = coordinates(JSON.parse(readFileSync(join(dir, file), "utf8")));
        if (keyFor(target) !== key) continue;
        const op = run(s, target);
        await op.task;
        // Don't put up more unlock prompts for the other bots after a refusal.
        if (op.state.status === "locked") return;
      } catch {
        /* Invalid or removed preferences must never trigger registration. */
      }
    }
  }
  function attach() {
    const s = session();
    if (
      s &&
      s.scope === active?.scope &&
      s.token === active.token &&
      s.origin === active.origin &&
      s.userId === active.userId
    )
      return;
    void stopAll();
    if (!s) return;
    active = s;
    void restoreOptedIn(s);
  }
  ipc.handle("feishu-onboarding:status", (_e, input: Target & { sessionId?: string }) => {
    const s = requireSession(),
      key = keyFor(input);
    const op = live.get(key);
    if (!op && existsSync(bindingFile(s, key)))
      return {
        status: "saved",
        hasBinding: true,
        autoReconnect: existsSync(preferenceFile(s, key)),
      };
    return op ? snapshotFor(op) : { status: "idle" };
  });
  ipc.handle("feishu-onboarding:auto-reconnect", (_e, input: Target & { enabled: boolean }) => {
    const s = requireSession(),
      target = coordinates(input),
      key = keyFor(target);
    const op = live.get(key);
    const file = preferenceFile(s, key);
    if (typeof input.enabled !== "boolean" || !existsSync(bindingFile(s, key)))
      throw new Error("未找到已保存的飞书连接");
    if (input.enabled) {
      if (!op?.record || op.state.status !== "connected") throw new Error("请先恢复飞书连接");
      const temp = file + "." + randomUUID();
      writeFileSync(temp, JSON.stringify(target), { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } else {
      rmSync(file, { force: true });
    }
    if (op) op.autoReconnect = input.enabled;
    return op ? snapshotFor(op) : { status: "saved", hasBinding: true, autoReconnect: false };
  });
  ipc.handle("feishu-onboarding:start", async (_e, input: Target & { avatarPng?: Uint8Array }) => {
    const s = requireSession(),
      target = coordinates(input),
      key = keyFor(target);
    const previous = live.get(key);
    if (
      previous?.state.status === "connected" &&
      previous.record?.workspaceId === null &&
      !previous.record.privateChatAuthorized
    ) {
      return upgradePrivateChat(s, previous, previous.record);
    }
    if (previous && !["expired", "failed", "locked"].includes(previous.state.status))
      return snapshotFor(previous);
    validateAvatar(input.avatarPng);
    if (previous) {
      previous.controller.abort();
      await previous.runtime?.close();
    }
    ensureCurrent(s);
    const concurrent = live.get(key);
    if (concurrent && concurrent !== previous) return snapshotFor(concurrent);
    return snapshotFor(run(s, target, input.avatarPng));
  });
  ipc.handle("feishu-onboarding:cancel", (_e, input: Target & { sessionId?: string }) => {
    requireSession();
    const key = keyFor(input),
      op = live.get(key);
    const authorization = op?.privateAuthorization;
    if (op && authorization?.state && input.sessionId === authorization.state.sessionId) {
      authorization.controller.abort();
      op.privateAuthorization = undefined;
      return snapshotFor(op);
    }
    if (
      op &&
      input.sessionId === op.state.sessionId &&
      !op.saved &&
      op.state.status !== "connected"
    ) {
      op.controller.abort();
      live.delete(key);
      return { status: "idle" };
    }
    return op ? snapshotFor(op) : { status: "idle" };
  });
  return { attach, stop: stopAll };
}
