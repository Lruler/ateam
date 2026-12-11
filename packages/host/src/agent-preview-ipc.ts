import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  AGENT_PREVIEW_IPC_ENV,
  AGENT_PREVIEW_TIMEOUT_MS,
  AgentPreviewRequestSchema,
  AgentPreviewResultSchema,
  type AgentPreviewHandler,
  type AgentPreviewResult,
} from '@silverhand/shared';
import { z } from 'zod';

const requestFrame = z
  .object({
    type: z.literal('agent-preview-request'),
    id: z.string().uuid(),
    request: AgentPreviewRequestSchema,
  })
  .strict();
const responseFrame = z
  .object({
    type: z.literal('agent-preview-response'),
    id: z.string().uuid(),
    result: AgentPreviewResultSchema,
  })
  .strict();

const unavailable = { kind: 'error', code: 'unavailable' } as const;
const failed = { kind: 'error', code: 'failed' } as const;

/** Only the daemon child connected by Desktop can send these requests. */
export function serveAgentPreview(
  child: ChildProcess,
  handle: AgentPreviewHandler,
  current: () => boolean,
): void {
  const receive = async (value: unknown) => {
    const frame = requestFrame.safeParse(value);
    if (!frame.success || !child.connected || !current()) return;
    const result = await handle(frame.data.request).catch(() => failed);
    if (child.connected && current()) {
      child.send({ type: 'agent-preview-response', id: frame.data.id, result }, () => {});
    }
  };
  child.on('message', receive);
  child.once('disconnect', () => child.off('message', receive));
}

export function connectDesktopPreview(): AgentPreviewHandler | undefined {
  const enabled = process.env[AGENT_PREVIEW_IPC_ENV] === '1';
  delete process.env[AGENT_PREVIEW_IPC_ENV];
  if (!enabled || !process.send || !process.connected) return undefined;

  const pending = new Map<string, (result: AgentPreviewResult) => void>();
  const receive = (value: unknown) => {
    const frame = responseFrame.safeParse(value);
    if (frame.success) pending.get(frame.data.id)?.(frame.data.result);
  };
  process.on('message', receive);
  process.once('disconnect', () => {
    process.off('message', receive);
    for (const resolve of pending.values()) resolve(unavailable);
  });

  return (request) =>
    new Promise((resolve) => {
      if (!process.connected || !process.send) {
        resolve(unavailable);
        return;
      }
      const id = randomUUID();
      const complete = (result: AgentPreviewResult) => {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(result);
      };
      const timeout = setTimeout(complete, AGENT_PREVIEW_TIMEOUT_MS, failed);
      pending.set(id, complete);
      process.send({ type: 'agent-preview-request', id, request }, (error) => {
        if (error) complete(unavailable);
      });
    });
}
