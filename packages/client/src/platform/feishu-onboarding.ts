export interface FeishuOnboardingTarget {
  /** Project-channel binding. Both are null for an Agent's own Feishu chat. */
  workspaceId: string | null;
  channelId: string | null;
  agentId: string;
}

export interface FeishuOnboardingSnapshot {
  status: "idle" | "waiting" | "connecting" | "connected" | "expired" | "failed";
  sessionId?: string;
  verificationUrl?: string;
  /** Milliseconds since the Unix epoch. */
  expiresAt?: number;
  groupUrl?: string;
  privateChatUrl?: string;
  needsPrivateChatPermission?: boolean;
  hasBinding?: boolean;
  message?: string;
}

export interface FeishuOnboardingCapability {
  start(
    target: FeishuOnboardingTarget & { avatarPng?: Uint8Array },
  ): Promise<FeishuOnboardingSnapshot>;
  status(
    target: FeishuOnboardingTarget & { sessionId?: string },
  ): Promise<FeishuOnboardingSnapshot>;
  cancel(target: FeishuOnboardingTarget & { sessionId: string }): Promise<FeishuOnboardingSnapshot>;
}
