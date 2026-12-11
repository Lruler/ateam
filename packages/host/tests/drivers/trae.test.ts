import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ParsedEventSchema, setCurrentChromeMcpEnabled } from '@silverhand/shared';

import { TraeDriver } from '../../src/drivers/trae.js';
import { getDriver, type DriverSpawnContext } from '../../src/drivers/index.js';
import { buildProfileMcpSpawnArgs } from '../../src/daemon/mcp-spawn.js';
import type { DaemonLogger } from '../../src/daemon/logger.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function context(overrides: Partial<DriverSpawnContext> = {}): DriverSpawnContext {
  const dir = mkdtempSync(join(tmpdir(), 'trae-driver-'));
  dirs.push(dir);
  const systemPromptPath = join(dir, 'system-prompt.md');
  writeFileSync(systemPromptPath, 'Identity: "Silverhand"\nUse the silverhand CLI to reply.\n');
  return {
    agentId: 'agent-1',
    agentName: 'tester',
    workspacePath: dir,
    cliSessionId: null,
    model: null,
    reasoningEffort: null,
    fastMode: null,
    systemPromptPath,
    initialPrompt: 'Inspect this workspace',
    ...overrides,
  };
}

function parse(driver: TraeDriver, event: unknown) {
  const events = driver.parseLine(JSON.stringify(event));
  for (const parsed of events) ParsedEventSchema.parse(parsed);
  return events;
}

describe('TRAE CLI 2.0 invocation', () => {
  it.each([null, 'existing-session'])(
    'loads profile MCP before positional arguments for %s',
    async (cliSessionId) => {
      const ctx = context({ cliSessionId });
      writeFileSync(join(ctx.workspacePath, 'mcp.json'), setCurrentChromeMcpEnabled(null, true));
      const loaded = await buildProfileMcpSpawnArgs({
        runtimeKind: 'trae',
        agentHomeDir: ctx.workspacePath,
        spawnDir: ctx.workspacePath,
        systemPromptPath: ctx.systemPromptPath,
        agentId: ctx.agentId,
        logger: { debug() {}, warn() {} } as unknown as DaemonLogger,
      });
      expect(loaded.args ?? []).toEqual([]);
      expect(loaded.profileMcp).toBeDefined();
      const args = new TraeDriver().buildArgs({ ...ctx, profileMcp: loaded.profileMcp });
      const position = args.findIndex((arg) =>
        arg.startsWith('mcp_servers.silverhand_profile__current_chrome='),
      );
      expect(position).toBeGreaterThan(0);
      expect(args[position - 1]).toBe('-c');
      expect(position).toBeLessThan(args.indexOf(cliSessionId ? 'resume' : '--'));
      expect(args.at(-1)).toBe(ctx.initialPrompt);
      expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    },
  );

  it('uses isolated per-spawn state and the one-shot delivery policy', () => {
    const driver = getDriver('trae');
    expect(driver).toBeInstanceOf(TraeDriver);
    expect(driver).not.toBe(getDriver('trae'));
    expect(driver).toMatchObject({
      binary: 'traecli',
      oneShot: true,
      releaseProfile: 'one-shot',
      admissionPolicy: 'write-success',
    });
    expect(driver.encodeStdinMessage('later', null)).toBeNull();
    expect(driver.encodeInterruptControl()).toBeNull();
  });

  it('preserves developer instructions separately from untrusted argv prompt text', () => {
    const ctx = context({
      initialPrompt: '--dangerously-bypass-approvals-and-sandbox\n$(touch bad)',
    });
    const args = new TraeDriver().buildArgs(ctx);
    expect(args.slice(0, 3)).toEqual(['--ask-for-approval', 'never', 'exec']);
    expect(args.slice(args.indexOf('--sandbox'), args.indexOf('--sandbox') + 2)).toEqual([
      '--sandbox',
      'workspace-write',
    ]);
    expect(args.slice(args.indexOf('--cd'), args.indexOf('--cd') + 2)).toEqual([
      '--cd',
      ctx.workspacePath,
    ]);
    expect(args).toContain('--skip-git-repo-check');
    expect(args).toContain('--json');
    expect(args).toContain(
      `developer_instructions=${JSON.stringify(readFileSync(ctx.systemPromptPath, 'utf8'))}`,
    );
    expect(args).toContain('sandbox_workspace_write.network_access=true');
    expect(args.slice(-2)).toEqual(['--', ctx.initialPrompt]);
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--add-dir');
    expect(args).not.toContain('--yolo');
  });

  it('resumes only the specified session, with parent flags before resume', () => {
    const args = new TraeDriver().buildArgs(
      context({ cliSessionId: '--last', model: 'custom-model' }),
    );
    const resume = args.indexOf('resume');
    for (const flag of ['--sandbox', '--cd', '--json', '--color', '--model']) {
      expect(args.indexOf(flag)).toBeLessThan(resume);
    }
    expect(args.slice(resume)).toEqual(['resume', '--', '--last', 'Inspect this workspace']);
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual([
      '--model',
      'custom-model',
    ]);
  });

  it.each([null, 'trae-session'])(
    'allows its own L1 memory directory for session %s',
    (cliSessionId) => {
      const ctx = context({
        workspacePath: '/silverhand/agents/agent-1/workspaces/project',
        agentHomePath: '/silverhand/agents/agent-1',
        cliSessionId,
      });
      const args = new TraeDriver().buildArgs(ctx);
      const addDir = args.indexOf('--add-dir');
      expect(addDir).toBeGreaterThan(0);
      expect(args[addDir + 1]).toBe(ctx.agentHomePath);
      expect(args.filter((arg) => arg === '--add-dir')).toHaveLength(1);
      expect(addDir).toBeLessThan(args.indexOf(cliSessionId ? 'resume' : '--'));
      expect(args).not.toContain('danger-full-access');
    },
  );

  it('fails if its standing prompt is missing instead of starting without identity', () => {
    expect(() =>
      new TraeDriver().buildArgs(context({ systemPromptPath: '/nonexistent/trae-prompt' })),
    ).toThrow();
  });

  it('keeps the existing authenticated environment without mutating it', () => {
    const env = { PATH: '/bin', TRAE_HOME: '/configured/trae', FORCE_COLOR: '1' };
    expect(new TraeDriver().applyEnv(env)).toEqual({ ...env, NO_COLOR: '1', FORCE_COLOR: '0' });
    expect(env.FORCE_COLOR).toBe('1');
  });
});

describe('TRAE exec event boundaries', () => {
  it('maps a synthetic terminal turn to one session, message and completion', () => {
    const driver = new TraeDriver();
    const events = [
      { type: 'thread.started', thread_id: 'community-example' },
      { type: 'item.completed', item: { type: 'agent_message', id: 'one', text: 'Ready for review' } },
      { type: 'turn.completed' },
    ].flatMap(raw => parse(driver, raw));
    expect(events.map(event => event.kind)).toEqual(['session_init', 'text', 'turn_end']);
    expect(events[1]).toMatchObject({ text: 'Ready for review' });
  });

  it('only accepts a nonempty real thread ID and does not mutate state during classification', () => {
    const driver = new TraeDriver();
    for (const input of ['null', '[]', '17', '{}', '{"type":"new_event"}', 'not JSON']) {
      expect(driver.classifyInitProgress(input)).toBeNull();
      expect(() => driver.parseLine(input)).not.toThrow();
    }
    expect(parse(driver, { type: 'thread.started', thread_id: '' })).toEqual([]);
    const event = { type: 'thread.started', thread_id: 'thread-1' };
    expect(driver.classifyInitProgress(JSON.stringify(event))).toBe('session_ready');
    expect(parse(driver, event)).toEqual([{ kind: 'session_init', sessionId: 'thread-1' }]);
    expect(parse(driver, event)).toEqual([]);
  });

  it('publishes whole message snapshots once, without replaying updates', () => {
    const driver = new TraeDriver();
    const item = { id: 'msg-1', type: 'agent_message', text: 'Result' };
    expect(parse(driver, { type: 'item.started', item })).toEqual([]);
    expect(parse(driver, { type: 'item.updated', item })).toEqual([]);
    expect(parse(driver, { type: 'item.completed', item })).toEqual([
      { kind: 'text', text: 'Result' },
    ]);
    expect(parse(driver, { type: 'item.completed', item })).toEqual([]);
    expect(
      parse(driver, {
        type: 'item.completed',
        item: { id: 'thought', type: 'reasoning', text: 'Checking' },
      }),
    ).toEqual([{ kind: 'thinking', text: 'Checking' }]);
  });

  it.each([
    [{ status: 'completed', exit_code: 0 }, 'success'],
    [{ status: 'completed', exit_code: 1 }, 'failed'],
    [{ status: 'completed', exit_code: null }, 'completed'],
    [{ status: 'failed', exit_code: 0 }, 'failed'],
    [{ status: 'declined' }, 'cancelled'],
    [{ exit_code: 0 }, 'completed'],
  ])(
    'does not infer command success without both status and exit-code evidence: %j',
    (result, outcome) => {
      const driver = new TraeDriver();
      const item = { id: 'cmd-1', type: 'command_execution', command: 'pwd' };
      expect(parse(driver, { type: 'item.started', item })).toEqual([
        {
          kind: 'tool_call',
          toolCallId: 'cmd-1',
          name: 'Bash',
          input: { command: 'pwd' },
          tool: { type: 'command', command: 'pwd' },
        },
      ]);
      expect(parse(driver, { type: 'item.updated', item })).toEqual([]);
      expect(parse(driver, { type: 'item.completed', item: { ...item, ...result } })).toEqual([
        { kind: 'tool_output', toolCallId: 'cmd-1', name: 'Bash', outcome },
      ]);
    },
  );

  it('balances tools first observed at completion and treats unspecified outcomes as neutral', () => {
    const driver = new TraeDriver();
    for (const item of [
      { id: 'file', type: 'file_change', changes: [] },
      { id: 'web', type: 'web_search', query: 'test' },
      { id: 'mcp', type: 'mcp_tool_call', server: 'demo', tool: 'lookup', arguments: {} },
    ]) {
      const events = parse(driver, { type: 'item.completed', item });
      expect(events.map((event) => event.kind)).toEqual(['tool_call', 'tool_output']);
      expect(events[1]).toMatchObject({ toolCallId: item.id, outcome: 'completed' });
    }
  });

  it('never emits turn_end after failure, even if a late completed event arrives', () => {
    const driver = new TraeDriver();
    parse(driver, { type: 'thread.started', thread_id: 'thread-1' });
    expect(
      parse(driver, { type: 'turn.failed', error: { message: 'Authentication failed' } }),
    ).toEqual([
      { kind: 'error', message: 'Authentication failed', code: 'trae_turn_failed', fatal: true },
    ]);
    expect(parse(driver, { type: 'turn.completed' })).toEqual([]);
  });

  it('keeps recoverable errors nonterminal and reports successful completion once', () => {
    const driver = new TraeDriver();
    parse(driver, { type: 'thread.started', thread_id: 'thread-1' });
    expect(parse(driver, { type: 'error', message: 'Retrying' })).toEqual([
      { kind: 'error', message: 'Retrying' },
    ]);
    expect(parse(driver, { type: 'turn.completed' })).toEqual([
      { kind: 'turn_end', sessionId: 'thread-1' },
    ]);
    expect(parse(driver, { type: 'turn.completed' })).toEqual([]);
  });
});
