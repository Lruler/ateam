#!/usr/bin/env node
// Local stand-in for Claude Code. The daemon and Ateam CLI it invokes are real.
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { appendFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

if (process.argv.includes('--version')) {
  console.log('2.1.210 (Claude Code)');
  process.exit(0);
}

const settingsPath = join(__dirname, 'fixture.json');
const readSettings = () => JSON.parse(readFileSync(settingsPath, 'utf8'));
const settings = readSettings();
if (
  !/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(settings.origin) ||
  process.env.ATEAM_SERVER_URL !== settings.origin
)
  process.exit(2);

const id = process.env.ATEAM_AGENT_ID;
const sessionId = randomUUID();
const write = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const record = (value) => appendFileSync(settings.log, JSON.stringify({ id, ...value }) + '\n');

function cli(args, input) {
  const result = spawnSync(process.execPath, [settings.cli, ...args], {
    input,
    timeout: 6000,
    encoding: 'utf8',
  });
  const resultText = (result.stdout || '').trim();
  let resultCode;
  try {
    resultCode = JSON.parse(resultText)?.code;
  } catch {}
  record({ command: args.slice(0, 2).join(' '), status: result.status, resultCode });
  if (result.status !== 0) throw new Error('Fixture CLI command failed');
}

let handledTask = false;
write({ type: 'system', subtype: 'init', session_id: sessionId });
const inputLines = createInterface({ input: process.stdin });
inputLines.on('line', (line) => {
  try {
    const frame = JSON.parse(line);
    if (frame.type !== 'user') return;
    const content = frame.message?.content;
    const body = content?.map((part) => part.text).join('\n') ?? '';
    const quotedReply = /用 ateam message send --target '(#conv:[\w-]+)' 回复，通过 --quote/.exec(
      body,
    );
    const sourceId = /\[msg_id=([\w-]+) sender=/.exec(body)?.[1];
    const task = /#task:(\d+)/.exec(body)?.[1];
    const target = /target=(#[^\s]+\/thread:[\w-]+)/.exec(body)?.[1];
    write({ type: 'command_lifecycle', command_uuid: frame.uuid, state: 'started' });
    const { workspaceId, frontId, qaId, qaName } = readSettings();
    if (quotedReply && sourceId) {
      const reply = ['message', 'send', '--target', quotedReply[1], '--quote', sourceId, '--anyway'];
      cli(reply, 'Checking the configuration.');
      cli(reply, '## Answer\n\n**391**');
    }
    if (!handledTask && task && target && (id === frontId || id === qaId)) {
      handledTask = true;
      record({ received: true, task, target });
      if (id === frontId) {
        cli(['task', 'claim', task, '--workspace-id', workspaceId]);
        cli(['task', 'assign', task, '--workspace-id', workspaceId, '--to', qaName]);
        cli(
          ['message', 'send', '--target', target, '--anyway'],
          '<ateam://agent/' + qaName + '> 请复核 #task:' + task + '。前端检查已完成。',
        );
      } else {
        cli(['task', 'status', task, '--workspace-id', workspaceId, '--status', 'in_review']);
        cli(['message', 'send', '--target', target, '--anyway'], '测试复核结果已记录。');
      }
    }
    write({ type: 'command_lifecycle', command_uuid: frame.uuid, state: 'completed' });
    write({
      type: 'result',
      subtype: 'success',
      session_id: sessionId,
      user_message_uuid: frame.uuid,
    });
  } catch {
    record({ error: true });
    process.exit(2);
  }
});
