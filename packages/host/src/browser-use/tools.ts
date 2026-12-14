import type { Tool } from '@modelcontextprotocol/sdk/types.js';

const str = { type: 'string' };
const num = { type: 'number' };
function tool(
  name: string,
  description: string,
  properties: Record<string, object> = {},
  required: string[] = [],
): Tool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  };
}

export const BROWSER_BACKEND_TOOL = tool(
  'browser_backend',
  'Read the default browser for a new task on this Agent computer. Call before ordinary browsing. If setup_required is true, enable Ego Lite in Ateam Agent settings on the Agent’s Mac. Use ego_* when Ego Lite is enabled and browser_* when the result is chrome. A request to operate a current Chrome tab always uses browser_*.',
);

/** Deliberately omit raw browser-level CDP, daemon control and arbitrary target_id bypasses. */
export const BROWSER_TOOLS: Tool[] = [
  tool('browser_list_tabs', 'List the existing Chrome tabs. Does not select or change them.'),
  tool(
    'browser_new_tab',
    'Create a new task tab in the current Chrome, retaining its login state. Existing tabs are preserved.',
    { url: str },
  ),
  tool(
    'browser_switch_tab',
    "Select an existing tab by exact targetId for this session. Rejects another session's active lease.",
    { target: str },
    ['target'],
  ),
  tool('browser_current_tab', "Show this session's selected tab, not another session's tab."),
  tool(
    'browser_release_tab',
    "Release this session's selected tab without closing it. Call when the browser task is finished.",
  ),
  tool(
    'browser_close_tab',
    "Close this session's selected tab. Only close existing user tabs when explicitly requested.",
  ),
  tool(
    'browser_goto',
    "Navigate this session's tab to a URL. Creates a task tab if none is selected.",
    { url: str },
    ['url'],
  ),
  tool(
    'browser_page_info',
    'Read selected page title, URL and viewport dimensions to verify navigation.',
  ),
  tool(
    'browser_screenshot',
    'Screenshot the selected page. Returns a viewable image and local PNG path. Images may be scaled; use browser_page_info viewport dimensions or browser_js getBoundingClientRect() to obtain CSS click coordinates.',
    { full: { type: 'boolean' }, max_dim: { type: 'integer', minimum: 100, maximum: 2000 } },
  ),
  tool(
    'browser_click',
    'Click CSS viewport coordinates, not raw pixels of a scaled screenshot. Read page state afterward to confirm the effect.',
    {
      x: num,
      y: num,
      button: { type: 'string', enum: ['left', 'right', 'middle'] },
      clicks: { type: 'integer', minimum: 1, maximum: 3 },
    },
    ['x', 'y'],
  ),
  tool(
    'browser_fill',
    'Fill an input by CSS selector. Read it afterward to verify.',
    { selector: str, text: str, clear_first: { type: 'boolean' } },
    ['selector', 'text'],
  ),
  tool('browser_type', "Type into the focused element on this session's page.", { text: str }, [
    'text',
  ]),
  tool(
    'browser_press',
    'Press a key on the selected page. modifiers: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift.',
    { key: str, modifiers: { type: 'integer', minimum: 0, maximum: 15 } },
    ['key'],
  ),
  tool('browser_scroll', 'Scroll at viewport coordinates.', { x: num, y: num, dy: num, dx: num }, [
    'x',
    'y',
  ]),
  tool(
    'browser_js',
    'Evaluate JavaScript in the selected page for DOM inspection or verification.',
    { expression: str },
    ['expression'],
  ),
  tool(
    'browser_wait_for_element',
    "Wait for a CSS selector on this session's page.",
    { selector: str, timeout: { type: 'number', minimum: 0, maximum: 30 } },
    ['selector'],
  ),
  tool('browser_wait_for_load', 'Wait for the selected page to finish loading.', {
    timeout: { type: 'number', minimum: 0, maximum: 30 },
  }),
];

const previewReference = { preview: str };
export const PREVIEW_TOOLS: Tool[] = [
  tool(
    'preview_snapshot',
    'Read visible text and clickable targets in the Ateam right pane. Use the preview reference from an Ateam Inspector message.',
    previewReference,
    ['preview'],
  ),
  tool(
    'preview_click',
    'Click a target returned by preview_snapshot in the same open Ateam preview. Read the page afterward to verify the effect.',
    { ...previewReference, target: str },
    ['preview', 'target'],
  ),
  tool(
    'preview_screenshot',
    'Capture the visible page in the Ateam right pane.',
    previewReference,
    ['preview'],
  ),
  tool(
    'preview_reload',
    'Refresh the same Ateam preview after changing the source.',
    previewReference,
    ['preview'],
  ),
];

export function validateBrowserCall(
  name: string,
  args: Record<string, unknown>,
  tools = BROWSER_TOOLS,
): void {
  const def = tools.find((t) => t.name === name);
  if (!def) throw new Error(`Unknown Browser Use tool: ${name}. Run ateam browser tools.`);
  for (const key of def.inputSchema.required ?? []) {
    if (args[key] === undefined) throw new Error(`Missing ${name} argument: ${key}`);
  }
  const props = def.inputSchema.properties as Record<
    string,
    { type: string; enum?: unknown[]; minimum?: number; maximum?: number }
  >;
  for (const [key, value] of Object.entries(args)) {
    const p = props[key];
    if (!p) throw new Error(`Unknown ${name} argument: ${key}`);
    if (p.type === 'integer' ? !Number.isInteger(value) : typeof value !== p.type)
      throw new Error(`Invalid ${name} argument: ${key}`);
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) ||
        (p.minimum !== undefined && value < p.minimum) ||
        (p.maximum !== undefined && value > p.maximum))
    )
      throw new Error(`Out-of-range ${name} argument: ${key}`);
    if (p.enum && !p.enum.includes(value)) throw new Error(`Invalid ${name} argument: ${key}`);
  }
}
