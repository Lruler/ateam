import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ATEAM_AUTH_TOKEN_ENV,
  ATEAM_CONVERSATION_ID_ENV,
  ATEAM_DAEMON_SOCKET_ENV,
  ATEAM_LAST_DELIVERED_SEQ_FILE_ENV,
} from '@ateam/shared';
import type { RuntimeScope } from '../protocol.js';
import {
  summarizeAteamEnvPresence,
  type AteamEnvPresenceSummary,
} from './spawn-diagnostics.js';

export interface AteamCliLauncher {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface SpawnPrepInput {
  runtimeScope: RuntimeScope;
  agentId: string;
  systemPromptText: string;
  ateamCli: AteamCliLauncher;
  /**
   * Per-spawn Ateam CLI identity/control-plane env. This is written into
   * the `ateam` shim itself so CLI calls still work when a runtime's tool
   * shell preserves PATH but scrubs the parent process env.
   */
  ateamEnv: Record<string, string>;
  browserMcpEnv?: Record<string, string>;
  daemonSocketPath?: string;
}

export interface SpawnPrepHandle {
  systemPromptPath: string;
  lastDeliveredSeqPath: string;
  binDir: string;
  browserMcpPath?: string;
  /** Secret-free proof of which required Ateam env keys were embedded. */
  ateamShimEnvPresence: AteamEnvPresenceSummary;
  /** The per-spawn temp dir (mkdtemp root). Other spawn-time generated
   *  files (e.g. the profile MCP config handed to a runtime) are written
   *  under here so they're cleaned up together. */
  dir: string;
  cleanup(): Promise<void>;
}

export async function prepareSpawnFiles(input: SpawnPrepInput): Promise<SpawnPrepHandle> {
  const scopeDir =
    input.runtimeScope.kind === 'agent'
      ? join('agent', input.agentId)
      : join(input.runtimeScope.conversation_id, input.agentId);
  const parentDir = join(tmpdir(), 'ateam', scopeDir);
  await mkdir(parentDir, { recursive: true });
  const dir = await mkdtemp(join(parentDir, 'spawn-'));

  const systemPromptPath = join(dir, 'system-prompt.md');
  // #task:2095: both scopes now write a bare `<seq>\n` scalar (the per-stream
  // `{version:1,streams}` JSON is retired), so the agent-arm `.json` filename
  // is gone — one filename for both, matching origin/main.
  const lastDeliveredSeqPath = join(dir, 'last-delivered-seq');
  const binDir = join(dir, 'bin');
  const cliShim = join(binDir, 'ateam');
  const shimEnv: Record<string, string> = {
    ...(input.ateamCli.env ?? {}),
    ...input.ateamEnv,
    ...(input.daemonSocketPath ? { [ATEAM_DAEMON_SOCKET_ENV]: input.daemonSocketPath } : {}),
    [ATEAM_LAST_DELIVERED_SEQ_FILE_ENV]: lastDeliveredSeqPath,
  };
  // A configured launcher may carry a legacy ambient conversation env of its
  // own. AgentSlot must delete it from the generated shim just as the child
  // process env does; omission from `ateamEnv` is not sufficient.
  if (input.runtimeScope.kind === 'agent') {
    delete shimEnv[ATEAM_CONVERSATION_ID_ENV];
  }
  const shim = renderAteamShim(
    input.ateamCli,
    shimEnv,
    input.runtimeScope.kind === 'agent' ? [ATEAM_CONVERSATION_ID_ENV] : [],
  );

  await Promise.all([
    mkdir(binDir, { recursive: true }),
    writeFile(systemPromptPath, input.systemPromptText, 'utf-8'),
  ]);
  await writeFile(cliShim, shim, { mode: 0o700 });
  const browserMcpPath = input.browserMcpEnv ? join(dir, 'browser-mcp') : undefined;
  if (browserMcpPath && input.browserMcpEnv) {
    // Codex and TRAE inline MCP configuration into argv. Keep the preview
    // token in this spawn's private directory, and omit the backend token.
    const browserShim = renderAteamShim(input.ateamCli, input.browserMcpEnv, [
      ATEAM_AUTH_TOKEN_ENV,
    ]);
    await writeFile(browserMcpPath, browserShim, { mode: 0o700 });
  }
  return {
    systemPromptPath,
    lastDeliveredSeqPath,
    binDir,
    browserMcpPath,
    ateamShimEnvPresence: summarizeAteamEnvPresence(shimEnv, {
      conversationIdRequired: input.runtimeScope.kind === 'conversation',
    }),
    dir,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function renderAteamShim(
  launcher: AteamCliLauncher,
  env: Record<string, string>,
  unsetKeys: readonly string[],
): string {
  const envAssignments = Object.entries(env)
    .map(([key, value]) => `export ${shellName(key)}=${shellString(value)}`)
    .join('\n');
  const envUnsets = unsetKeys.map((key) => `unset ${shellName(key)}`).join('\n');
  const command = [launcher.command, ...launcher.args].map((part) => shellString(part)).join(' ');
  return ['#!/bin/sh', 'set -eu', envUnsets, envAssignments, `exec ${command} "$@"`, '']
    .filter((line) => line.length > 0)
    .join('\n');
}

function shellName(value: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return value;
  throw new Error(`invalid env var name for ateam shim: ${value}`);
}

function shellString(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
