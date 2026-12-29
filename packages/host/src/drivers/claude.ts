import { claudeTurnUsage } from './turn-usage.js';
import { randomUUID } from 'node:crypto';
import { type Driver, type DriverSpawnContext, type ParsedEvent } from './index.js';
import {
  classifyStreamJsonInitProgress,
  encodeStreamJsonUserMessage,
  parseStreamJsonLine,
} from './stream-json.js';

const DISALLOWED_TOOLS = [
  'EnterPlanMode',
  'ExitPlanMode',
  'ScheduleWakeup',
  'CronCreate',
  'CronList',
  'CronDelete',
].join(',');

const MAX_SEEN_TOOL_IDS = 16_384;
const MAX_ASSISTANT_MESSAGE_IDS = 16_384;

function singletonInputUuid(frame: Record<string, unknown>): string | undefined {
  const primary = frame.user_message_uuid;
  const all = frame.user_message_uuids;
  return typeof primary === 'string' &&
    primary.length > 0 &&
    Array.isArray(all) &&
    all.length === 1 &&
    all[0] === primary
    ? primary
    : undefined;
}

function finalAnswerInputUuids(frame: Record<string, unknown>): readonly string[] | undefined {
  const { user_message_uuid: primary, user_message_uuids: inputs } = frame;
  if (inputs === undefined) {
    if (primary === undefined) return undefined;
    return typeof primary === 'string' && primary.length > 0 ? [primary] : [];
  }
  return Array.isArray(inputs) &&
    inputs.every((input) => typeof input === 'string' && input.length > 0) &&
    (primary === undefined || inputs.includes(primary))
    ? inputs
    : [];
}

/**
 * Claude Code driver.
 *
 * Reference: behaviour mirrored from `@slock-ai/daemon` (claude.ts) plus
 * the canonical `control_request` interrupt format extracted from the
 * Claude Code binary itself.
 *
 * Notes:
 * - Stream-json bidirectional: we both consume claude's output and write
 *   user messages on stdin in the same JSON-line format.
 * - We pass the standing system prompt via `--append-system-prompt-file`
 *   (file path) rather than `--append-system-prompt <text>`, since the
 *   synthesized §4.7 platform prompt easily exceeds argv length limits.
 *   `--append-system-prompt-file` *appends* our platform manual onto
 *   Claude Code's built-in system prompt (tool usage, CLAUDE.md handling,
 *   etc.) rather than replacing it — this keeps Claude's native coding
 *   affordances intact and aligns Claude with the Codex driver, whose
 *   `developerInstructions` already layers on top of Codex's base prompt.
 * - We delete `CLAUDECODE` from the env to keep nested invocations from
 *   tripping Claude's "I'm running inside Claude Code" branch.
 */
export class ClaudeDriver implements Driver {
  readonly kind = 'claude' as const;
  readonly binary = 'claude';
  readonly kickoffMode = 'requires_first_message' as const;
  readonly releaseProfile = 'tool-boundary-steer' as const;
  // #task:2210: claude echoes our payload uuid on `command_lifecycle`
  // frames; `input_lifecycle{state:'started'}` is the per-payload proof
  // the turn actually consumed this batch. Settle on it.
  readonly admissionPolicy = 'lifecycle-start' as const;
  readonly oneShot = false;
  readonly supportsNativeStandingPrompt = true;
  readonly initLivenessSilenceMs = 30 * 1000;
  readonly initPreProtocolCapMs = 5 * 60 * 1000;
  // 60s post-protocol budget. Aligned with codex driver — the post-protocol
  // window measures time from first well-formed JSON frame to `system.init`,
  // and we want all runtimes to share a single recovery budget so PR-A
  // failure-mode triage (`reason=post_protocol`) doesn't depend on driver.
  readonly initPostProtocolMs = 60 * 1000;

  private readonly origins = new WeakMap<ParsedEvent, string>();
  private readonly seenToolIds = new Set<string>();
  private readonly pendingTools = new Map<string, string>();
  private readonly assistantOrigins = new Map<string, string | null>();
  private readonly activeInputs = new Set<string>();
  private continuationOrigin: string | undefined;
  private toolIdLimitReached = false;

  buildArgs(ctx: DriverSpawnContext): string[] {
    const args = [
      '--dangerously-skip-permissions',
      '--allow-dangerously-skip-permissions',
      '--verbose',
      '--permission-mode',
      'bypassPermissions',
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--disallowed-tools',
      DISALLOWED_TOOLS,
      '--append-system-prompt-file',
      ctx.systemPromptPath,
    ];
    // Omitting --model lets Claude inherit its configured provider/model.
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.cliSessionId) {
      args.push('--resume', ctx.cliSessionId);
    }
    return args;
  }

  applyEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const env = { ...baseEnv };
    delete env.CLAUDECODE;
    return env;
  }

  encodeStdinMessage(
    content: string,
    cliSessionId: string | null,
    opts?: { payloadUuid?: string },
  ): string {
    // #task:1558 B' (product decision, thread 2026-07-20): send an
    // explicit `priority:"next"` on every user frame. The A/B runs
    // showed identical behavior with and without it on 2.1.210, but
    // the explicit field states our tool-boundary-steer intent and
    // guards against a future default-behavior change; first-frame
    // priority on an idle session was probed and behaves normally.
    // Undocumented-field maintenance cost is tracked in the design doc.
    return encodeStreamJsonUserMessage(content, cliSessionId, opts?.payloadUuid, {
      priority: 'next',
    });
  }

  encodeInterruptControl(): string {
    return JSON.stringify({
      type: 'control_request',
      request_id: randomUUID(),
      request: { subtype: 'interrupt' },
    });
  }

  parseLine(line: string, exclusiveTaskOrigin?: string): ParsedEvent[] {
    const events = parseStreamJsonLine(line, {
      runtimeLabel: 'Claude',
      classifyError: classifyClaudeError,
      implicitToolSuccess: true,
    });
    if (events.length === 0) return events;
    const relevant = events.some((event) => event.kind !== 'unknown');
    if (!relevant) return events;
    const frame = JSON.parse(line) as Record<string, unknown>;
    const origin = singletonInputUuid(frame);
    const hasOriginFields =
      frame.user_message_uuid !== undefined || frame.user_message_uuids !== undefined;
    let toolOrigin = origin;
    // Claude emits one assistant message in multiple frames. The input UUID
    // may appear only on the text/thinking frame before its tool use.
    if (frame.type === 'assistant' && frame.parent_tool_use_id == null) {
      const id = (frame.message as { id?: unknown } | null | undefined)?.id;
      if (typeof id === 'string' && id.length > 0) {
        const previous = this.assistantOrigins.get(id);
        if (hasOriginFields && (!origin || (previous !== undefined && previous !== origin))) {
          if (previous !== undefined || this.assistantOrigins.size < MAX_ASSISTANT_MESSAGE_IDS) {
            this.assistantOrigins.set(id, null);
          }
          this.continuationOrigin = undefined;
          toolOrigin = undefined;
        } else {
          if (!hasOriginFields) {
            // A new root message after a proved tool result continues the
            // same input only while the supervisor holds its exclusive turn.
            toolOrigin =
              previous === undefined &&
              this.assistantOrigins.size < MAX_ASSISTANT_MESSAGE_IDS &&
              exclusiveTaskOrigin !== undefined &&
              this.continuationOrigin === exclusiveTaskOrigin &&
              this.activeInputs.size === 1 &&
              this.activeInputs.has(exclusiveTaskOrigin)
                ? exclusiveTaskOrigin
                : (previous ?? undefined);
          } else if (exclusiveTaskOrigin && origin !== exclusiveTaskOrigin) {
            this.continuationOrigin = undefined;
          }
          if (previous === undefined && this.assistantOrigins.size < MAX_ASSISTANT_MESSAGE_IDS) {
            this.assistantOrigins.set(id, toolOrigin ?? null);
          }
        }
      }
    } else if (frame.type === 'assistant') {
      toolOrigin = undefined;
    }
    for (const event of events) {
      switch (event.kind) {
        case 'input_lifecycle':
          if (event.state === 'started') {
            this.continuationOrigin = undefined;
            if (this.activeInputs.size > 0 && !this.activeInputs.has(event.commandUuid)) {
              this.pendingTools.clear();
            }
            this.activeInputs.add(event.commandUuid);
            if (this.activeInputs.size === 1) this.origins.set(event, event.commandUuid);
          } else if (event.state === 'completed') {
            this.activeInputs.delete(event.commandUuid);
            if (this.continuationOrigin === event.commandUuid) this.continuationOrigin = undefined;
          }
          break;
        case 'tool_call': {
          const id = event.toolCallId;
          if (!id || this.toolIdLimitReached) break;
          if (this.seenToolIds.has(id)) {
            this.pendingTools.delete(id);
            break;
          }
          if (this.seenToolIds.size === MAX_SEEN_TOOL_IDS) {
            this.toolIdLimitReached = true;
            this.seenToolIds.clear();
            this.pendingTools.clear();
            break;
          }
          this.seenToolIds.add(id);
          if (toolOrigin && this.activeInputs.size === 1 && this.activeInputs.has(toolOrigin)) {
            this.pendingTools.set(id, toolOrigin);
            this.origins.set(event, toolOrigin);
          }
          break;
        }
        case 'tool_output': {
          const id = event.toolCallId;
          if (!id) break;
          const owner = this.pendingTools.get(id);
          this.pendingTools.delete(id);
          if (
            frame.parent_tool_use_id == null &&
            owner &&
            this.activeInputs.size === 1 &&
            this.activeInputs.has(owner) &&
            (!hasOriginFields || owner === origin)
          ) {
            this.origins.set(event, owner);
            this.continuationOrigin = owner === exclusiveTaskOrigin ? owner : undefined;
          } else {
            this.continuationOrigin = undefined;
          }
          break;
        }
        case 'turn_end':
          if (frame.type === 'result') {
            const usage = claudeTurnUsage(frame);
            if (usage) event.usage = usage;
          }
          if (!origin || this.continuationOrigin === origin) this.continuationOrigin = undefined;
          if (origin) {
            this.origins.set(event, origin);
            this.activeInputs.delete(origin);
            for (const [id, input] of this.pendingTools) {
              if (input === origin) this.pendingTools.delete(id);
            }
          } else {
            this.activeInputs.clear();
            this.pendingTools.clear();
          }
          break;
      }
    }
    return events;
  }

  taskActivityOrigin(event: ParsedEvent): string | undefined {
    return this.origins.get(event);
  }

  hasActiveTurn(): boolean {
    return this.activeInputs.size > 0;
  }

  finalAnswerFromLine(line: string) {
    // The supervisor calls this on a line already parsed as turn_end.
    const frame = JSON.parse(line) as Record<string, unknown>;
    const content =
      frame.type === 'result' &&
      frame.subtype === 'success' &&
      frame.is_error === false &&
      frame.stop_reason === 'end_turn' &&
      typeof frame.result === 'string'
        ? frame.result.trim() || null
        : null;
    return { content, inputUuids: finalAnswerInputUuids(frame) };
  }

  classifyInitProgress(line: string): 'protocol_ready' | 'session_ready' | null {
    return classifyStreamJsonInitProgress(line);
  }
}

function classifyClaudeError(message: string): { code?: string; fatal?: boolean } {
  if (
    message.includes('No conversation found with session ID:') ||
    message.includes('--resume requires a valid session ID')
  ) {
    return { code: 'session_not_found', fatal: true };
  }
  return {};
}
