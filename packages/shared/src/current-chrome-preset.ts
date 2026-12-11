import type { McpServerConfig } from './mcp-config.js';

/** Versioned, opt-in connection to Chrome's existing default profile. */
export const CURRENT_CHROME_MCP_SERVER = 'current_chrome';
const ARGS = [
  '--registry=https://registry.npmjs.org',
  '-y',
  'chrome-devtools-mcp@1.12.0',
  '--autoConnect',
  '--no-usage-statistics',
  '--no-performance-crux',
];

export function currentChromeMcpServer(): McpServerConfig {
  return { command: 'npx', args: [...ARGS] };
}

/** Only the exact managed preset can be removed or receive automatic approval. */
export function isCurrentChromeMcpServer(server: McpServerConfig | undefined): boolean {
  return (
    !!server &&
    !('url' in server) &&
    server.command === 'npx' &&
    JSON.stringify(server.args) === JSON.stringify(ARGS) &&
    Object.keys(server.env ?? {}).length === 0
  );
}

export const CURRENT_CHROME_AGENT_INSTRUCTIONS = `
Current Chrome browser tools are enabled through the profile current_chrome MCP server.
These tools connect to the user's already-running Chrome and reuse its login state.
List pages before acting, identify the task's target tab, and use its pageId when available.
Preserve other existing tabs and the user's login state. Do not close, navigate, log out,
or clear data in unrelated tabs. Only change those states when the user explicitly asks.
If a new page is needed, create a dedicated task tab. Do not launch another browser or
switch to a fresh profile to work around connection failures. Report the actual error;
Chrome remote-debugging connection permission must be granted by the user.
`;
