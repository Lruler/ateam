import { delimiter } from 'node:path';
import {
  AGENT_PREVIEW_TOKEN_ENV,
  expandProxyEnv,
  SILVERHAND_AGENT_ID_ENV,
  SILVERHAND_AUTH_TOKEN_ENV,
  SILVERHAND_CONVERSATION_ID_ENV,
  SILVERHAND_DAEMON_SOCKET_ENV,
  SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV,
  SILVERHAND_SERVER_URL_ENV,
} from '@silverhand/shared';
import { DONE_DATA_DIR_ENV } from '@silverhand/shared/app-data-layout';
import type { DaemonProxyConfig } from './proxy-config.js';
import type { Driver } from '../drivers/index.js';
import type { StartOptions } from '../protocol.js';

const HOST_CONTROL_KEYS = new Set([
  AGENT_PREVIEW_TOKEN_ENV,
  DONE_DATA_DIR_ENV,
  'SILVERHAND_DIR',
  'SILVERHAND_BROWSER_USE_HOME',
  'SILVERHAND_BROWSER_USE_RUNTIME_DIR',
  'SILVERHAND_BROWSER_USE_COMMAND',
]);

export interface DaemonSpawnEnvInput {
  driver: Driver;
  options: StartOptions;
  conversationId: string;
  agentId: string;
  daemonSocketPath?: string;
  lastDeliveredSeqPath?: string;
  binDir: string;
  /**
   * Daemon-local control-plane origin from the current outbound attachment.
   * Standalone backends do not know how this host should reach them; Desktop
   * writes that URL into daemon config and the daemon owns injecting it into
   * child CLI env.
   */
  controlPlaneServerUrl?: string | null;
  proxyConfig?: DaemonProxyConfig;
  baseProcessEnv?: NodeJS.ProcessEnv;
  managedEnv?: NodeJS.ProcessEnv;
}

export function buildDaemonSpawnEnv(input: DaemonSpawnEnvInput): NodeJS.ProcessEnv {
  const options = input.options;
  let env = input.driver.applyEnv(input.baseProcessEnv ?? process.env);
  if (
    input.proxyConfig?.proxy_url &&
    input.proxyConfig.proxy_runtimes.includes(options.driver.kind)
  ) {
    const proxyEnv = expandProxyEnv(input.proxyConfig.proxy_url);
    if (proxyEnv) env = { ...env, ...proxyEnv };
  }

  // Keep local data and browser-control endpoints on the host side of the boundary.
  const userEnv = Object.fromEntries(
    (options.env_policy.user_env ?? [])
      .filter(({ name }) => !HOST_CONTROL_KEYS.has(name))
      .map(({ name, value }) => [name, value]),
  );
  env = { ...env, ...userEnv, ...input.managedEnv };
  const serverUrl = input.controlPlaneServerUrl;
  if (!serverUrl) {
    throw new Error(
      'runtime_start: no Ateam server URL supplied by server and no daemon-local control-plane URL is attached',
    );
  }

  if (env.PATH === undefined && process.env.PATH !== undefined) {
    env = { ...env, PATH: process.env.PATH };
  }

  const currentPath = env.PATH ?? '';
  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    [SILVERHAND_AGENT_ID_ENV]: input.agentId,
    [SILVERHAND_SERVER_URL_ENV]: serverUrl,
    [SILVERHAND_AUTH_TOKEN_ENV]: options.env_policy.silverhand.auth_token,
    PATH: currentPath ? `${input.binDir}${delimiter}${currentPath}` : input.binDir,
  };
  // Always apply the host's current scope, including the absence of optional fields.
  const scoped = {
    [SILVERHAND_CONVERSATION_ID_ENV]:
      options.runtime_scope.kind === 'conversation' ? input.conversationId : undefined,
    [SILVERHAND_DAEMON_SOCKET_ENV]: input.daemonSocketPath,
    [SILVERHAND_LAST_DELIVERED_SEQ_FILE_ENV]: input.lastDeliveredSeqPath,
  };
  for (const [key, value] of Object.entries(scoped)) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  return childEnv;
}
