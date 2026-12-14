import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import type { RuntimeInfo, RuntimeKind } from '@ateam/shared';
import { probeNativeRuntimeModels } from '../src/native-runtime-models.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fake(kind: RuntimeKind, program: string, version = '2.2.7') {
  const root = await mkdtemp(join(tmpdir(), 'models-test-'));
  roots.push(root);
  const binary = join(root, 'runtime');
  await writeFile(binary, `#!${process.execPath}\n${program}`);
  await chmod(binary, 0o700);
  const runtime: RuntimeInfo = {
    kind,
    state: 'present',
    reason: 'resolved',
    installed: true,
    binary,
    version,
  };
  return { root, runtime };
}
const lines = `const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value)+'\\n');
readline.createInterface({input:process.stdin}).on('line', line => { const m=JSON.parse(line);`;

it('Codex initializes once and collects all pages without sending a turn', async () => {
  const { runtime, root } = await fake(
    'codex',
    `${lines}
    if(m.method==='initialize') send({id:m.id,result:{}});
    else if(m.method==='model/list') send({id:m.id,result: m.params.cursor
      ? {data:[{id:'second',supportedReasoningEfforts:[]},{id:'first'},{id:'hidden',hidden:true}],nextCursor:null}
      : {data:[{id:'first',model:'first',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'high'},{reasoningEffort:'future-tier'}],defaultReasoningEffort:'high'}],nextCursor:'page-2'}});
    else if(m.method!=='initialized') process.exit(2);
  });`,
  );
  expect(await probeNativeRuntimeModels(runtime, { root })).toEqual({
    status: 'ok',
    models: ['first', 'second'],
  });
});

it('Codex refuses a repeated pagination cursor instead of looping', async () => {
  const { runtime, root } = await fake(
    'codex',
    `${lines}
    if(m.method==='initialize') send({id:m.id,result:{}});
    if(m.method==='model/list') send({id:m.id,result:{data:[],nextCursor:'same'}});
  });`,
  );
  expect((await probeNativeRuntimeModels(runtime, { root })).status).toBe('error');
});

it('Pi uses in-memory RPC and keeps provider-qualified model IDs', async () => {
  const { runtime, root } = await fake(
    'pi',
    `${lines}
    if(m.type!=='get_available_models'||!process.argv.includes('--no-session')) process.exit(2);
    send({type:'response',id:m.id,success:true,data:{models:[{provider:'p1',id:'m'},{provider:'p2',id:'m'}]}});
  });`,
  );
  expect(await probeNativeRuntimeModels(runtime, { root })).toEqual({
    status: 'ok',
    models: ['p1/m', 'p2/m'],
  });
});

it('Grok reads initialize metadata without creating a session', async () => {
  const { runtime, root } = await fake(
    'grok',
    `${lines}
    if(m.method!=='initialize'||!process.argv.includes('--no-leader')) process.exit(2);
    send({id:m.id,result:{protocolVersion:1,_meta:{modelState:{availableModels:[{modelId:'grok-model'}]}}}});
  });`,
  );
  expect(await probeNativeRuntimeModels(runtime, { root })).toEqual({
    status: 'ok',
    models: ['grok-model'],
  });
});

it.each(['1.9.0', '2.2.7'])(
  'OpenCode %s uses only provider/model output and v2 standalone',
  async (version) => {
    const { runtime, root } = await fake(
      'opencode',
      `
    if(process.argv.includes('--standalone')!==${version.startsWith('2')}) process.exit(2);
    console.log('Loading models...\\np1/m\\np2/m\\np1/m');`,
      version,
    );
    expect(await probeNativeRuntimeModels(runtime, { root })).toEqual({
      status: 'ok',
      models: ['p1/m', 'p2/m'],
    });
  },
);

it('empty native metadata differs from a failed probe', async () => {
  const { runtime, root } = await fake(
    'pi',
    `${lines}send({id:m.id,type:'response',success:true,data:{models:[]}}); });`,
  );
  expect(await probeNativeRuntimeModels(runtime, { root })).toEqual({ status: 'ok', models: [] });
  expect(
    await probeNativeRuntimeModels({ ...runtime, binary: join(root, 'missing') }, { root }),
  ).toEqual({ status: 'error', models: [] });
});

it('Qoder never launches a discovery process', async () => {
  const { runtime, root } = await fake(
    'qoder',
    `require('node:fs').writeFileSync(${JSON.stringify('must-not-exist')},'bad')`,
  );
  expect((await probeNativeRuntimeModels(runtime, { root })).status).toBe('unsupported');
  expect(await readdir(root)).toEqual(['runtime']);
});

it('deadline kills a silent process and removes its private cwd', async () => {
  const { runtime, root } = await fake(
    'pi',
    `require('node:fs').writeFileSync(process.env.PID_FILE,String(process.pid)); setInterval(()=>{},100);`,
  );
  const pidFile = join(root, 'pid');
  expect(
    (
      await probeNativeRuntimeModels(runtime, {
        root,
        timeoutMs: 2000,
        env: { ...process.env, PID_FILE: pidFile },
      })
    ).status,
  ).toBe('error');
  const pid = Number(await readFile(pidFile, 'utf8'));
  expect(() => process.kill(pid, 0)).toThrow();
  expect((await readdir(root)).filter((x) => x.startsWith('probe-'))).toEqual([]);
});

it('bounds output rather than buffering unlimited runtime diagnostics', async () => {
  const { runtime, root } = await fake(
    'pi',
    `process.stdout.write('x'.repeat(3*1024*1024));setInterval(()=>{},100);`,
  );
  expect((await probeNativeRuntimeModels(runtime, { root })).status).toBe('error');
});

it('OpenCode resolves its version within the same bounded probe', async () => {
  const { runtime, root } = await fake(
    'opencode',
    `
    if(process.argv.includes('--version')) console.log('opencode 2.2.7');
    else if(process.argv.includes('--standalone')) console.log('provider/model');
    else process.exit(2);
  `,
  );
  expect(
    await probeNativeRuntimeModels({ ...runtime, version: null }, { root, timeoutMs: 2000 }),
  ).toEqual({ status: 'ok', models: ['provider/model'] });
});
it('OpenCode version output is bounded and never starts an unknown service', async () => {
  const { runtime, root } = await fake(
    'opencode',
    `
    if(process.argv.includes('--version')) process.stdout.write('x'.repeat(70000));
    else require('node:fs').writeFileSync('unexpected-service', 'started');
  `,
  );
  expect(
    (await probeNativeRuntimeModels({ ...runtime, version: null }, { root, timeoutMs: 2000 }))
      .status,
  ).toBe('unsupported');
  expect(await readdir(root)).toEqual(['runtime']);
});

it.each([false, true])(
  'Antigravity reads model-specific thinking levels and protects existing sessions (%s)',
  async (existing) => {
    const id = 'a7ca6905-3dcb-47b4-9133-3010a19d0ee0';
    const { runtime, root } = await fake(
      'antigravity',
      `${lines}
    if (!process.argv.includes('acp') || process.env.SSH_TTY) process.exit(4);
    const model = currentValue => ({id:'model',currentValue,options:[
      {value:'fast',name:'Fast model'},{value:'deep',name:'Deep model'}]});
    if(m.method==='initialize') {
      if(m.params.clientInfo.name !== 'ateam') process.exit(2);
      send({id:m.id,result:{protocolVersion:1}});
    } else if(m.method==='session/new') {
      const file=require('node:path').join(process.env.HOME,'.gemini','antigravity-cli','conversations','${id}.db');
      if(!require('node:fs').existsSync(file)) require('node:fs').writeFileSync(file,'probe');
      send({id:m.id,result:{sessionId:'${id}',configOptions:[model('fast')]}});
    } else if(m.method==='session/set_config_option' && m.params.value==='deep') {
      send({id:m.id,result:{configOptions:[model('deep'),{id:'thought_level',options:[{value:'max'},{value:'BAD'}]}]}});
    } else if(m.method==='session/close') send({id:m.id,result:{}});
    else process.exit(3);
  });`,
    );
    const dir = join(root, '.gemini', 'antigravity-cli', 'conversations');
    await mkdir(dir, { recursive: true });
    if (existing) await writeFile(join(dir, id + '.db'), 'existing');
    const env = { ...process.env, HOME: root, SSH_TTY: 'ssh' };
    expect(await probeNativeRuntimeModels(runtime, { root, env })).toEqual({
      status: 'ok',
      models: ['fast', 'deep'],
      default_model: 'fast',
      model_names: { fast: 'Fast model', deep: 'Deep model' },
      reasoning_by_model: { fast: { supported_efforts: [] }, deep: { supported_efforts: ['max'] } },
    });
    if (existing) expect(await readFile(join(dir, id + '.db'), 'utf8')).toBe('existing');
    else expect(await readdir(dir)).toEqual([]);
  },
);
