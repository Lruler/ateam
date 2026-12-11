import { parseMcpConfig } from './mcp-config.js';
import {
  CURRENT_CHROME_MCP_SERVER,
  currentChromeMcpServer,
  isCurrentChromeMcpServer,
} from './current-chrome-preset.js';

export * from './current-chrome-preset.js';

/** Update only our preset; never repair malformed JSON or overwrite a custom server. */
export function setCurrentChromeMcpEnabled(raw: string | null, enabled: boolean): string {
  const parsed = parseMcpConfig(raw ?? '');
  if (!parsed.ok) throw new Error(parsed.error);
  const servers = { ...parsed.config.mcpServers };
  const existing = servers[CURRENT_CHROME_MCP_SERVER];
  if (existing && !isCurrentChromeMcpServer(existing)) {
    throw new Error('The current_chrome server name is already used by a custom configuration.');
  }
  if (enabled) servers[CURRENT_CHROME_MCP_SERVER] = currentChromeMcpServer();
  else delete servers[CURRENT_CHROME_MCP_SERVER];
  return JSON.stringify({ mcpServers: servers }, null, 2);
}
