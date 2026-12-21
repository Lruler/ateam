import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function run(
  args: string[],
  options: {
    chromeConfigured?: boolean;
    desktop?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'ateam-browser-cli-'));
  dirs.push(dir);
  if (options.chromeConfigured) {
    writeFileSync(
      join(dir, '.ateam-chrome-connection'),
      '/custom/chrome/NativeMessagingHosts/host.json\n',
    );
  }
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve('src/cli.ts'), 'browser', ...args],
    {
      cwd: resolve('.'),
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        ...(options.desktop
          ? {
              ATEAM_AGENT_PREVIEW_TOKEN: '67d509e2-3073-45ae-8539-52bbce53bb55',
              ATEAM_DAEMON_SOCKET: 'unused',
            }
          : {}),
        ATEAM_BROWSER_SCOPE: 'offline-check',
        ATEAM_BROWSER_USE_RUNTIME_DIR: dir,
        ATEAM_BROWSER_USE_COMMAND: '/missing/browser-harness-mcp',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => (stdout += c));
  child.stderr.on('data', (c) => (stderr += c));
  child.stdin.end();
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Browser CLI did not exit'));
    }, 15_000);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

describe('host-local browser CLI boundary', () => {
  it('reports Chrome when there is no local Ateam desktop data directory', async () => {
    const result = await run(['call', 'browser_backend', '{}']);
    expect(result.code).toBe(0);
    expect(JSON.parse(JSON.parse(result.stdout).content[0].text)).toEqual({
      default_browser: 'chrome',
    });
  });

  it('offers only scoped browser tasks and Inspector operations in a desktop runtime', async () => {
    const result = await run(['tools'], { desktop: true });
    const names = JSON.parse(result.stdout).tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'browser_start',
        'browser_snapshot',
        'browser_screenshot',
        'browser_tab',
        'browser_activity',
        'browser_act',
        'browser_handoff',
        'browser_resume',
        'browser_finish',
        'preview_click',
      ]),
    );
    expect(names).not.toContain('browser_js');
    expect(names).not.toContain('browser_list_tabs');
  });

  it('discovers tools without backend credentials or installed Browser Harness', async () => {
    const result = await run(['tools']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).tools.map((t: { name: string }) => t.name)).toContain(
      'browser_new_tab',
    );
  });
  it('returns a real failure exit code and installation advice when Browser Harness is missing', async () => {
    const result = await run(['call', 'browser_list_tabs', '{}']);
    expect(result.code).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.isError).toBe(true);
    expect(output.content[0].text).toContain('uv tool install');
    expect(result.stderr).not.toContain('ATEAM_AUTH_TOKEN');
  });
  it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
    'requires reconnection after the configured Ateam extension disconnects',
    async () => {
      const result = await run(['call', 'browser_list_tabs', '{}'], { chromeConfigured: true });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).content[0].text).toContain(
        'legacy Chrome connection is unavailable',
      );
    },
  );
});
