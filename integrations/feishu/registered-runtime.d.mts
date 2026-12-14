export interface PrivateChatRegistration {
  appId: string;
  appSecret: string;
  brand: 'feishu' | 'lark';
  ownerOpenId: string;
  groupRequestId: string;
}
export interface RegisteredBot extends PrivateChatRegistration {
  tenantKey: string;
  botOpenId: string;
  /** null for an Agent-level binding, which talks through a direct pair. */
  workspaceId: string | null;
  channelId: string;
  chatId: string;
  agentId: string;
}
export interface RuntimeSession {
  origin: string;
  scope: string;
  userId: string;
  token: string;
  assertCurrent(): void;
  request?(url: string | URL, init?: RequestInit): Promise<Response>;
}
export type RegistrationConnectionState = 'connecting' | 'connected' | 'failed';
export function createPrivateChat(record: PrivateChatRegistration, name: string): Promise<string>;
export function startRegisteredRuntime(
  record: RegisteredBot,
  session: RuntimeSession,
  stateFile: string,
  onState: (state: RegistrationConnectionState, message?: string) => void,
): { close(): Promise<void> };
