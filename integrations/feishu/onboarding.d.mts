export type FeishuCredentials = {
  appId: string;
  appSecret: string;
  ownerOpenId: string;
  brand: 'feishu' | 'lark';
};
export type FeishuAgentProfile = { name: string; avatarUrl?: string; avatarPng?: Uint8Array };
export type FeishuBotInfo = Omit<FeishuCredentials, 'appSecret'> & {
  tenantKey: string;
  botOpenId: string;
  botName: string;
  avatarUrl?: string;
  brandingStatus: 'accepted' | 'needs_publish' | 'needs_attention';
  brandingMessage?: string;
};
export function inspectAgentBot(
  credentials: FeishuCredentials,
  profile: FeishuAgentProfile,
  options?: { signal?: AbortSignal },
): Promise<FeishuBotInfo>;
export function registerAgentBot(
  options: FeishuAgentProfile & {
    signal?: AbortSignal;
    onQRCode: (code: { url: string; expiresAt: number }) => void;
    onCredentials?: (credentials: FeishuCredentials) => Promise<void> | void;
    onAuthorized: (info: FeishuCredentials & FeishuBotInfo) => Promise<void> | void;
  },
): Promise<FeishuBotInfo>;
