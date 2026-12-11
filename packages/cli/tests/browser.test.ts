import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    withAppDataRoot?: boolean;
    overrideAppDataRoot?: string;
    egoSelection?: string;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'silverhand-browser-cli-'));
  dirs.push(dir);
  if (options.chromeConfigured) {
    writeFileSync(
      join(dir, '.maestro-chrome-connection'),
      '/custom/chrome/NativeMessagingHosts/host.json\n',
    );
  }
  if (options.egoSelection !== undefined) {
    const preferences = join(dir, 'browser-use', 'ego');
    mkdirSync(preferences, { recursive: true });
    writeFileSync(join(preferences, 'selection.json'), options.egoSelection);
  }
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve('src/cli.ts'), 'browser', ...args],
    {
      cwd: resolve('.'),
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        ...(options.withAppDataRoot ? { DONE_DATA_DIR: dir } : {}),
        ...(options.overrideAppDataRoot && { DONE_DATA_DIR: options.overrideAppDataRoot }),
        SILVERHAND_BROWSER_SCOPE: 'offline-check',
        SILVERHAND_BROWSER_USE_RUNTIME_DIR: dir,
        SILVERHAND_BROWSER_USE_COMMAND: '/missing/browser-harness-mcp',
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

  it.skipIf(process.platform !== 'darwin')(
    'reports Ego Lite setup on a fresh Mac instead of sending a background task to Chrome',
    async () => {
      const result = await run(['call', 'browser_backend', '{}'], { withAppDataRoot: true });
      expect(result.code).toBe(0);
      expect(JSON.parse(JSON.parse(result.stdout).content[0].text)).toMatchObject({
        default_browser: 'ego',
        setup_required: true,
      });
    },
  );

  it.skipIf(process.platform !== 'darwin')(
    'offers the managed Ego tools on the local Mac while preserving Chrome tools',
    async () => {
      const result = await run(['tools'], { withAppDataRoot: true });
      expect(result.code).toBe(0);
      const tools = JSON.parse(result.stdout).tools.map((tool: { name: string }) => tool.name);
      expect(tools).toEqual(
        expect.arrayContaining(['browser_backend', 'browser_new_tab', 'ego_open']),
      );
    },
  );

  it.skipIf(process.platform !== 'darwin').each([
    ['{"profileId":null}', 'chrome'],
    ['{"profileId":"Profile 1"}', 'ego'],
  ])('honors the saved preference %s', async (egoSelection, backend) => {
    const result = await run(['call', 'browser_backend', '{}'], {
      withAppDataRoot: true,
      egoSelection,
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(JSON.parse(result.stdout).content[0].text)).toEqual({
      default_browser: backend,
    });
  });

  it.skipIf(process.platform !== 'darwin')(
    'reports a corrupt Ego selection instead of silently switching to the live Chrome identity',
    async () => {
      const result = await run(['call', 'browser_backend', '{}'], {
        withAppDataRoot: true,
        egoSelection: '{',
      });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ isError: true });
      expect(result.stdout).not.toContain('default_browser');
    },
  );

  it.skipIf(process.platform !== 'darwin')(
    'reports an invalid data directory rather than selecting Chrome',
    async () => {
      const result = await run(['call', 'browser_backend', '{}'], {
        overrideAppDataRoot: './relative-data',
      });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ isError: true });
      expect(result.stdout).not.toContain('default_browser');
    },
  );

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
    expect(result.stderr).not.toContain('SILVERHAND_AUTH_TOKEN');
  });
  it.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
    'requires reconnection after the configured Ateam extension disconnects',
    async () => {
      const result = await run(['call', 'browser_list_tabs', '{}'], { chromeConfigured: true });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).content[0].text).toContain(
        'Chrome extension is disconnected',
      );
    },
  );
});
