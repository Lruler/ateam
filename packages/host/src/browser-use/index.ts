import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { BrowserUseBridge } from './bridge.js';
import { chromeNativeManifestPath, removeChromeHost } from './chrome-connection.js';
import { BROWSER_BACKEND_TOOL, BROWSER_TOOLS, PREVIEW_TOOLS, TASK_TOOLS } from './tools.js';
import { callPreviewTool, previewConnection } from './preview-tools.js';

export const BROWSER_HELP = `ateam browser — Browser Use on the Agent's computer
  ateam browser tools
  ateam browser call <tool> '<JSON arguments>'
  ateam browser mcp
Use browser_start for desktop tasks. Use preview_* for an Ateam Inspector reference.
Without Desktop, browser_backend reports the local Chrome compatibility tools.
`;

/** Local process commands: deliberately independent of backend credentials and HTTP routes. */
export async function runBrowserCommand(args: string[]): Promise<number> {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    process.stdout.write(BROWSER_HELP);
    return 0;
  }
  if (args[0] === 'tools' && args.length === 1) {
    process.stdout.write(JSON.stringify({ tools: availableTools() }) + '\n');
    return 0;
  }
  // Allow existing installations to disconnect the legacy native host.
  if (
    args[0] === 'chrome-remove' &&
    (args.length === 1 || (args.length === 3 && args[1] === '--user-data-dir'))
  ) {
    await removeChromeHost(chromeNativeManifestPath(args[2]));
    return 0;
  }
  if (args[0] === 'chrome-host' && args.length === 2) {
    const { runChromeHost } = await import('./chrome-host.js');
    return runChromeHost(args[1]);
  }
  if (args[0] !== 'mcp' && args[0] !== 'call') throw new Error(BROWSER_HELP);
  let bridge: BrowserUseBridge | undefined;
  const call = async (
    name: string,
    input: Record<string, unknown>,
    cli: boolean,
    signal?: AbortSignal,
  ) => {
    if (name.startsWith('preview_')) return callPreviewTool(name, input, cli, signal);
    if (name === BROWSER_BACKEND_TOOL.name) {
      if (Object.keys(input).length) {
        return {
          isError: true,
          content: [{ type: 'text' as const, text: 'browser_backend takes no arguments.' }],
        };
      }
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ default_browser: previewConnection() ? 'auto' : 'chrome' }),
          },
        ],
      };
    }
    if (previewConnection()) return callPreviewTool(name, input, cli, signal);
    return (bridge ??= new BrowserUseBridge()).call(name, input, signal);
  };
  if (args[0] === 'call') {
    if (args.length < 2 || args.length > 3) throw new Error(BROWSER_HELP);
    const input: unknown = JSON.parse(args[2] ?? '{}');
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('Browser arguments must be a JSON object.');
    try {
      const result = await call(args[1]!, input as Record<string, unknown>, true);
      // CLI consumers use the image path; do not flood their context with base64.
      process.stdout.write(
        JSON.stringify({ ...result, content: result.content.filter((c) => c.type !== 'image') }) +
          '\n',
      );
      return result.isError ? 1 : 0;
    } finally {
      await bridge?.close();
    }
  }
  if (args.length !== 1) throw new Error(BROWSER_HELP);
  const server = new Server(
    { name: 'ateam-browser-use', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: availableTools(),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
    call(request.params.name, request.params.arguments ?? {}, false, extra.signal),
  );
  await server.connect(new StdioServerTransport());
  await new Promise<void>((resolve) => {
    server.onclose = () => {
      void (bridge?.close() ?? Promise.resolve()).finally(resolve);
    };
  });
  return 0;
}

function availableTools() {
  return [
    BROWSER_BACKEND_TOOL,
    ...(previewConnection() ? [...TASK_TOOLS, ...PREVIEW_TOOLS] : BROWSER_TOOLS),
  ];
}
