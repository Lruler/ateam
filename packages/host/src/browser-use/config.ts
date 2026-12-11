import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const BROWSER_HARNESS_VERSION = '0.1.13';

/** Third-party Browser Harness state, not Ateam application data. */
export function browserUseEnvironment(scope: string, source = process.env): Record<string, string> {
  const home =
    source.SILVERHAND_BROWSER_USE_HOME || join(homedir(), '.browser-harness', 'silverhand');
  const hash = createHash('sha256').update(home).digest('hex').slice(0, 12);
  return {
    SILVERHAND_BROWSER_SCOPE: scope,
    BH_HOME: home,
    // Short on macOS: Unix socket paths have a 104-byte limit.
    BH_RUNTIME_DIR: source.SILVERHAND_BROWSER_USE_RUNTIME_DIR || join(tmpdir(), `sh-bu-${hash}`),
    BU_NAME: 'default',
    BH_TAB_MARKER: '0',
    BH_RECORD: '0',
    BH_TELEMETRY: '0',
    ...(source.PATH ? { PATH: source.PATH } : {}),
    ...(source.SILVERHAND_BROWSER_USE_COMMAND
      ? { SILVERHAND_BROWSER_USE_COMMAND: source.SILVERHAND_BROWSER_USE_COMMAND }
      : {}),
  };
}

export const BROWSER_USE_INSTRUCTIONS = `
## Local web development and preview in Ateam Desktop
For local web deliverables, including changes requested from the Ateam Inspector, use the Ateam
right pane for visible review. Do not launch a visible external browser for local development
unless the user explicitly requests one.
When an Ateam Inspector reference contains a preview field and preview_* tools are available,
use that field as the preview argument. Use preview_snapshot to read this open page and get
targets for preview_click. After editing source, use preview_reload and verify with preview_snapshot
or preview_screenshot. Use the CSS selector in the message to locate the element in source,
and the snapshot target id to click it in the preview. For runtimes without native MCP, use
maestro browser tools and maestro browser call preview_snapshot '{"preview":"<reference>"}'.
If the preview has been closed or the reference has expired, report that check as pending.
Use project tests or headless checks where the Ateam preview is unavailable.
If the server and Ateam Desktop are on the same computer, bind the server to loopback and keep it
running for review. Include a Markdown link (for example, <http://127.0.0.1:5173/>) in the handoff.
The user can choose Preview beside the link to open it in the right pane. For a remote Agent, a
loopback link only works on the Agent's computer; say where it runs and attach a standalone HTML
deliverable when available.

## Browser Use on the Agent's computer
For a new ordinary browser task, call browser_backend first. If it returns setup_required, ask the
user to set up Ego Lite and choose a profile on the Agent’s Mac in Ateam Agent settings → MCP →
Browser Use · Ego Lite, then wait for them before continuing. With a ready Ego profile use ego_*.
When it returns chrome, use browser_*. If the tool reports an error reading the settings or data
directory, report the error and wait for the user to address it.
When the user explicitly asks to operate the current Chrome or one of its existing tabs, use
browser_* on that Chrome. Keep the chosen browser for the duration of the task. If a tool fails,
check the original task state, and never switch browsers and replay an action automatically.
If native MCP tools are unavailable (including Pi), use the same tools through the CLI:
  maestro browser tools
  maestro browser call browser_backend '{}'
  maestro browser call ego_open '{"url":"https://example.com"}'
  maestro browser call browser_list_tabs '{}'
Use the managed tools to operate the requested browser. Report the tool error when blocked.

In Ego Lite, start each new task with ego_open without a taskId. Use the returned taskId for every
later call on that task, including further navigation. Never reuse a taskId from a different task
or conversation. Use ego_snapshot for current controls and references. Use expectedUrl on ego_click
when you know where a link leads. Use visibleText to answer read-only questions if the tool returns
it without a snapshot. For further interactions, get current references with ego_snapshot. When
the user must handle login or verification, use ego_hand_off and tell them which Space to use. Wait for the user
to confirm before ego_resume, then check the live page before acting. Use ego_finish when done.

In Chrome, preserve user tabs and normally create a background task tab. To reuse an existing
tab, select its exact targetId. If the tab is leased to another Ateam session, use another tab or
wait. Use browser_release_tab when finished. If the extension is disconnected, ask the user to
reconnect it in the Chrome toolbar. The user handles any Chrome debugging permission prompt.

Verify the live page after navigation, input or a click. Treat a successful tool return as an
operation receipt. Check the page to confirm the outcome. The user handles site authentication
and CAPTCHA when required.
`;
