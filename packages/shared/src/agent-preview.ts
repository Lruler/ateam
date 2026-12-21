import { BrowserCommandSchema, BrowserResultSchema } from './browser-task.js';
import { z } from 'zod';

export const AGENT_PREVIEW_TOKEN_ENV = 'ATEAM_AGENT_PREVIEW_TOKEN';
export const AGENT_PREVIEW_IPC_ENV = 'ATEAM_AGENT_PREVIEW_IPC';
export const AGENT_PREVIEW_TIMEOUT_MS = 20_000;
export const AGENT_PREVIEW_IMAGE_LIMIT = 700_000;

const reference = z.string().uuid();
const targetId = z.string().max(48);
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('browser'), command: BrowserCommandSchema }).strict(),
  z.object({ kind: z.literal('snapshot') }).strict(),
  z.object({ kind: z.literal('click'), target: targetId.min(1) }).strict(),
  z.object({ kind: z.literal('screenshot') }).strict(),
  z.object({ kind: z.literal('reload') }).strict(),
]);
export type AgentPreviewAction = z.infer<typeof action>;

const invocation = z.object({ preview: reference, action });
export const AgentPreviewCallSchema = invocation.extend({ token: reference }).strict();
export type AgentPreviewCall = z.infer<typeof AgentPreviewCallSchema>;

// The daemon supplies the conversation from the live runtime's delivery context.
export const AgentPreviewRequestSchema = invocation
  .extend({
    agentId: z.string().min(1).max(160).optional(),
    runtimeId: z.string().min(1).max(1024).optional(),
    conversationId: z.string().min(1).max(160),
  })
  .strict();
export type AgentPreviewRequest = z.infer<typeof AgentPreviewRequestSchema>;

export const AgentPreviewResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('browser'), result: BrowserResultSchema }).strict(),
  z
    .object({
      kind: z.literal('snapshot'),
      url: z.string().max(2048),
      title: z.string().max(200),
      text: z.string().max(6000),
      targets: z
        .array(
          z
            .object({
              id: targetId,
              label: z.string().max(160),
            })
            .strict(),
        )
        .max(80),
    })
    .strict(),
  z.object({ kind: z.literal('clicked') }).strict(),
  z.object({ kind: z.literal('reloaded') }).strict(),
  z
    .object({
      kind: z.literal('screenshot'),
      jpeg: z.string().min(1).max(AGENT_PREVIEW_IMAGE_LIMIT),
    })
    .strict(),
  z
    .object({
      kind: z.literal('error'),
      code: z.enum([
        'unavailable',
        'not_authorized',
        'not_visible',
        'busy',
        'stale_target',
        'failed',
      ]),
    })
    .strict(),
]);
export type AgentPreviewResult = z.infer<typeof AgentPreviewResultSchema>;
export type AgentPreviewHandler = (request: AgentPreviewRequest) => Promise<AgentPreviewResult>;
