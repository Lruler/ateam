import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { access, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { appRootEnvOverride } from '@silverhand/shared/app-data-layout';
import { BrowserUseBridge } from './bridge.js';
import {
  chromeNativeManifestPath,
  installChromeHost,
  removeChromeHost,
} from './chrome-connection.js';
import { EgoBrowserBridge, EGO_BROWSER_TOOLS } from './ego-bridge.js';
import { readLocalBrowserPreference, supportsEgoBrowser } from './ego-setup.js';
import { BROWSER_BACKEND_TOOL, BROWSER_TOOLS, PREVIEW_TOOLS } from './tools.js';
import { callPreviewTool, previewConnection } from './preview-tools.js';

export const BROWSER_HELP = `ateam browser — Browser Use on the Agent's computer
  ateam browser tools
  ateam browser call <tool> '<JSON arguments>'
  ateam browser mcp
  ateam browser chrome-setup [--user-data-dir <absolute path>]
  ateam browser chrome-remove [--user-data-dir <absolute path>]
Call browser_backend to see the default browser on this computer.
Use ego_* for background browsing when Ego Lite is configured in Ateam.
Use browser_* for the current Chrome, with its own login state and tabs.
In a local Ateam Agent session, preview_* tools use the right pane via an Inspector reference.
`;

async function configureChrome(args: string[]): Promise<number> {
  if (args.length !== 1 && !(args.length === 3 && args[1] === '--user-data-dir')) {
    throw new Error(BROWSER_HELP);
  }
  const manifest = chromeNativeManifestPath(args[2]);
  if (args[0] === 'chrome-remove') {
    await removeChromeHost(manifest);
    process.stdout.write('Ateam native host removed. Disconnect or remove Ateam in Chrome.\n');
    return 0;
  }
  const invocation = await realpath(process.argv[1]!);
  const entry = invocation.endsWith('.ts')
    ? resolve(dirname(invocation), '../dist/cli.js')
    : invocation;
  const extensionDir = join(dirname(entry), 'chrome-extension');
  await access(join(extensionDir, 'manifest.json')).catch(() => {
    throw new Error('Ateam Chrome extension files are missing. Build the Ateam CLI first.');
  });
  await installChromeHost(entry, manifest);
  process.stdout.write(
    'In chrome://extensions, enable Developer mode, then use Load unpacked with:\n' +
      extensionDir +
      '\n' +
      'Click Ateam in the Chrome toolbar to connect.\n' +
      'Turn off remote debugging in chrome://inspect/#remote-debugging to clear any old connection.\n',
  );
  return 0;
}

/** Local process commands: deliberately independent of backend credentials and HTTP routes. */
export async function runBrowserCommand(args: string[]): Promise<number> {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    process.stdout.write(BROWSER_HELP);
    return 0;
  }
  const configuredRoot = supportsEgoBrowser() ? appRootEnvOverride() : null;
  const egoDataRoot = configuredRoot && isAbsolute(configuredRoot) ? configuredRoot : undefined;
  if (args[0] === 'tools' && args.length === 1) {
    process.stdout.write(JSON.stringify({ tools: availableTools(egoDataRoot) }) + '\n');
    return 0;
  }
  if (args[0] === 'chrome-setup' || args[0] === 'chrome-remove') return configureChrome(args);
  if (args[0] === 'chrome-host' && args.length === 2) {
    const { runChromeHost } = await import('./chrome-host.js');
    return runChromeHost(args[1]);
  }
  if (args[0] !== 'mcp' && args[0] !== 'call') throw new Error(BROWSER_HELP);
  let bridge: BrowserUseBridge | undefined;
  let egoBridge: EgoBrowserBridge | undefined;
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
      if (configuredRoot && !egoDataRoot) {
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: 'Ateam Browser Use requires an absolute data directory on this Mac.',
            },
          ],
        };
      }
      try {
        const preference = egoDataRoot ? await readLocalBrowserPreference(egoDataRoot) : null;
        const setupRequired = preference?.browser === 'ego' && preference.profileId === null;
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                default_browser: preference?.browser ?? 'chrome',
                ...(setupRequired && {
                  setup_required: true,
                  message:
                    'On the Agent’s Mac, set up Ego Lite and select a profile in Ateam Agent settings → MCP → Browser Use · Ego Lite.',
                }),
              }),
            },
          ],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: 'The default browser setting could not be read. Open Ateam Browser Use settings to choose the browser again.',
            },
          ],
        };
      }
    }
    if (name.startsWith('ego_')) {
      if (!egoDataRoot) {
        return {
          isError: true,
          content: [
            { type: 'text' as const, text: 'Ego Lite is unavailable on this Agent computer.' },
          ],
        };
      }
      return (egoBridge ??= new EgoBrowserBridge(egoDataRoot)).call(name, input, signal);
    }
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
    { name: 'silverhand-browser-use', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: availableTools(egoDataRoot),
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

function availableTools(egoDataRoot?: string) {
  return [
    ...(previewConnection() ? PREVIEW_TOOLS : []),
    BROWSER_BACKEND_TOOL,
    ...BROWSER_TOOLS,
    ...(egoDataRoot ? EGO_BROWSER_TOOLS : []),
  ];
}
