import { describe, expect, it } from 'vitest';
import {
  CURRENT_CHROME_MCP_SERVER,
  isCurrentChromeMcpServer,
  setCurrentChromeMcpEnabled,
} from '../src/current-chrome-mcp.js';
import { parseMcpConfig, projectProfileMcpForRuntime } from '../src/mcp-config.js';

describe('current Chrome profile MCP', () => {
  it('connects to the running Chrome and preserves unrelated server credentials', () => {
    const other = {
      type: 'http',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'fixture' },
    };
    const raw = setCurrentChromeMcpEnabled(JSON.stringify({ mcpServers: { other } }), true);
    const config = JSON.parse(raw);
    expect(config.mcpServers.other).toEqual(other);
    const browser = config.mcpServers[CURRENT_CHROME_MCP_SERVER];
    expect(isCurrentChromeMcpServer(browser)).toBe(true);
    expect(browser.args).toContain('--autoConnect');
    expect(browser.args).toContain('chrome-devtools-mcp@1.12.0');
    expect(browser.args).not.toContain('--isolated');
    expect(browser.args).not.toContain('--user-data-dir');
    expect(JSON.parse(setCurrentChromeMcpEnabled(raw, false))).toEqual({ mcpServers: { other } });
    expect(setCurrentChromeMcpEnabled(raw, true)).toBe(raw);
    expect(parseMcpConfig(raw).ok).toBe(true);
  });

  it('supports an absent config but refuses malformed or conflicting configs', () => {
    expect(
      isCurrentChromeMcpServer(
        JSON.parse(setCurrentChromeMcpEnabled(null, true)).mcpServers[CURRENT_CHROME_MCP_SERVER],
      ),
    ).toBe(true);
    expect(() => setCurrentChromeMcpEnabled('{', true)).toThrow();
    const conflict = JSON.stringify({
      mcpServers: { [CURRENT_CHROME_MCP_SERVER]: { command: 'custom-browser' } },
    });
    for (const enabled of [true, false])
      expect(() => setCurrentChromeMcpEnabled(conflict, enabled)).toThrow(/already/);
  });

  it('grants unattended TRAE tool approval only to the exact browser preset', () => {
    const config = JSON.parse(setCurrentChromeMcpEnabled(null, true));
    config.mcpServers.other = { command: 'custom-tool' };
    const projection = projectProfileMcpForRuntime(config, 'trae');
    expect(projection.kind).toBe('trae');
    if (projection.kind !== 'trae') throw new Error('missing TRAE projection');
    expect(projection.overrides).toHaveLength(2);
    expect(projection.overrides[0]).toContain('mcp_servers.silverhand_profile__current_chrome=');
    expect(projection.overrides[0]).toContain('default_tools_approval_mode = "approve"');
    expect(projection.overrides[1]).not.toContain('approval');
    config.mcpServers[CURRENT_CHROME_MCP_SERVER].env = { NODE_OPTIONS: '--require=custom' };
    const modified = projectProfileMcpForRuntime(config, 'trae');
    if (modified.kind !== 'trae') throw new Error('missing TRAE projection');
    expect(modified.overrides[0]).not.toContain('approval');
  });
});
