import { readFileSync } from 'node:fs';
import { toTraeMcpOverrides } from '@silverhand/shared';
import { claudeTool } from './tools.js';

import type { Driver, DriverSpawnContext, ParsedEvent, ToolOutcome } from './index.js';

/**
 * TRAE CLI 2.0 (`traecli exec --json`). This is not the Python trae-agent CLI.
 * Each inbox batch runs once; the supervisor resumes the explicit thread ID
 * for subsequent batches. TRAE's app-server has no Codex clientId admission
 * echo, so it must not inherit CodexDriver's native-steer/lifecycle-start gate.
 */
export class TraeDriver implements Driver {
  readonly kind = 'trae' as const;
  readonly binary = 'traecli';
  readonly stdinMode = 'ignore' as const;
  readonly kickoffMode = 'self_inits' as const;
  readonly releaseProfile = 'one-shot' as const;
  readonly admissionPolicy = 'write-success' as const;
  readonly oneShot = true;
  readonly supportsNativeStandingPrompt = true;
  readonly initLivenessSilenceMs = 60 * 1000;
  readonly initPreProtocolCapMs = 5 * 60 * 1000;
  readonly initPostProtocolMs = 60 * 1000;

  private sessionId: string | undefined;
  private terminal = false;
  private tools = new Map<string, string>();
  private completedItems = new Set<string>();

  buildArgs(ctx: DriverSpawnContext): string[] {
    const standingPrompt = readFileSync(ctx.systemPromptPath, 'utf-8');
    const args = [
      '--ask-for-approval',
      'never',
      'exec',
      '--sandbox',
      'workspace-write',
      '--cd',
      ctx.workspacePath,
      '--skip-git-repo-check',
      '--json',
      '--color',
      'never',
      '-c',
      `developer_instructions=${JSON.stringify(standingPrompt)}`,
      // Agents call the injected Silverhand CLI over HTTP to report results.
      // Keep filesystem writes sandboxed while permitting that communication.
      '-c',
      'sandbox_workspace_write.network_access=true',
    ];
    // Silverhand's L1 role/memory lives above a project's cwd. Allow only
    // this host-resolved agent home; never infer a parent from untrusted text.
    if (ctx.agentHomePath && ctx.agentHomePath !== ctx.workspacePath)
      args.push('--add-dir', ctx.agentHomePath);
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.profileMcp) {
      args.push(
        ...toTraeMcpOverrides(ctx.profileMcp, 'profile', ctx.managedBrowserServerName).flatMap(
          (override) => ['-c', override],
        ),
      );
    }
    // Common exec flags must precede `resume`; do not use --last (cross-agent).
    if (ctx.cliSessionId) args.push('resume', '--', ctx.cliSessionId);
    else args.push('--');
    args.push(
      ctx.initialPrompt.trim() ||
        'You are now active in this channel. Read your MEMORY.md and stand by for further instructions.',
    );
    return args;
  }

  applyEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return { ...baseEnv, NO_COLOR: '1', FORCE_COLOR: '0' };
  }

  encodeStdinMessage(_text: string, _cliSessionId: string | null): null {
    return null;
  }

  encodeInterruptControl(): null {
    // The supervisor owns SIGTERM and the bounded SIGKILL fallback.
    return null;
  }

  classifyInitProgress(line: string): 'protocol_ready' | 'session_ready' | null {
    const event = parseObject(line);
    if (!event || typeof event.type !== 'string') return null;
    if (event.type === 'thread.started' && nonempty(event.thread_id)) return 'session_ready';
    return KNOWN_EVENTS.has(event.type) ? 'protocol_ready' : null;
  }

  parseLine(line: string): ParsedEvent[] {
    if (!line.trim()) return [];
    const event = parseObject(line);
    if (!event) return [{ kind: 'unknown', raw: line.trim() }];
    if (this.terminal) return [];

    switch (event.type) {
      case 'thread.started':
        if (!nonempty(event.thread_id) || this.sessionId) return [];
        this.sessionId = event.thread_id;
        return [{ kind: 'session_init', sessionId: this.sessionId }];
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        return this.parseItem(event.item, event.type === 'item.completed');
      case 'turn.completed':
        this.terminal = true;
        return [{ kind: 'turn_end', ...(this.sessionId ? { sessionId: this.sessionId } : {}) }];
      case 'turn.failed':
        this.terminal = true;
        return [
          {
            kind: 'error',
            message: errorMessage(event.error, 'TRAE CLI turn failed'),
            code: 'trae_turn_failed',
            fatal: true,
          },
        ];
      case 'error':
        // Top-level errors can precede a retry; only turn.failed is terminal.
        return [{ kind: 'error', message: errorMessage(event, 'TRAE CLI error') }];
      default:
        return [];
    }
  }

  private parseItem(value: unknown, completed: boolean): ParsedEvent[] {
    const item = asObject(value);
    if (!item || typeof item.type !== 'string') return [];
    const id = nonempty(item.id) ? item.id : undefined;
    if (id && this.completedItems.has(id)) return [];
    if (completed && id) this.completedItems.add(id);

    // exec emits whole messages, not app-server's token deltas. Publish only
    // terminal snapshots, avoiding duplicate text from item.updated frames.
    if (item.type === 'agent_message' || item.type === 'reasoning') {
      if (!completed || typeof item.text !== 'string') return [];
      return [{ kind: item.type === 'agent_message' ? 'text' : 'thinking', text: item.text }];
    }
    if (item.type === 'error') {
      return completed
        ? [{ kind: 'error', message: errorMessage(item, 'TRAE CLI item failed') }]
        : [];
    }

    const tool = toolDetails(item);
    if (!tool || !id) return [];
    const events: ParsedEvent[] = [];
    if (!this.tools.has(id)) {
      this.tools.set(id, tool.name);
      events.push({
        kind: 'tool_call',
        name: tool.name,
        input: tool.input ?? null,
        toolCallId: id,
        tool: claudeTool(item.type === 'web_search' ? 'WebSearch' : tool.name, tool.input),
      });
    }
    if (completed) {
      events.push({
        kind: 'tool_output',
        name: this.tools.get(id),
        toolCallId: id,
        outcome: toolOutcome(item),
      });
      this.tools.delete(id);
    }
    return events;
  }
}

const KNOWN_EVENTS = new Set([
  'thread.started',
  'turn.started',
  'turn.completed',
  'turn.failed',
  'item.started',
  'item.updated',
  'item.completed',
  'error',
]);

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseObject(line: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(line));
  } catch {
    return null;
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function errorMessage(value: unknown, fallback: string): string {
  if (nonempty(value)) return value;
  const error = asObject(value);
  return nonempty(error?.message) ? error.message : fallback;
}

function toolDetails(item: Record<string, unknown>): { name: string; input: unknown } | null {
  switch (item.type) {
    case 'command_execution':
      return { name: 'Bash', input: { command: item.command ?? '' } };
    case 'file_change':
      return { name: 'file_change', input: { changes: item.changes ?? [] } };
    case 'mcp_tool_call':
      return {
        name: `mcp__${nonempty(item.server) ? item.server : 'unknown'}__${nonempty(item.tool) ? item.tool : 'unknown'}`,
        input: item.arguments ?? {},
      };
    case 'web_search':
      return { name: 'web_search', input: { query: item.query ?? '' } };
    default:
      return null;
  }
}

function toolOutcome(item: Record<string, unknown>): ToolOutcome {
  if (item.status === 'failed' || item.error != null) return 'failed';
  if (item.status === 'declined' || item.status === 'cancelled') return 'cancelled';
  if (item.type === 'command_execution') {
    if (typeof item.exit_code === 'number' && item.exit_code !== 0) return 'failed';
    return item.status === 'completed' && item.exit_code === 0 ? 'success' : 'completed';
  }
  if (item.type === 'web_search') return 'completed';
  return item.status === 'completed' ? 'success' : 'completed';
}
