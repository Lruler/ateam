import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ATEAM_AGENT_ID_ENV,
  ATEAM_AUTH_TOKEN_ENV,
  ATEAM_CONVERSATION_ID_ENV,
  ATEAM_DAEMON_SOCKET_ENV,
  ATEAM_LAST_DELIVERED_SEQ_FILE_ENV,
  ATEAM_SERVER_URL_ENV,
} from '@ateam/shared';
import { prepareSpawnFiles, type SpawnPrepHandle } from '../src/daemon/spawn-prep.js';

const handles: SpawnPrepHandle[] = [];

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.cleanup()));
});

describe('prepareSpawnFiles', () => {
  it('writes a self-contained ateam shim with per-spawn CLI env', async () => {
    const handle = await prepareSpawnFiles({
      runtimeScope: {
        kind: 'conversation',
        conversation_id: 'conv-shim',
        agent_id: 'agent-shim',
      },
      agentId: 'agent-shim',
      systemPromptText: 'system prompt',
      ateamCli: {
        command: process.execPath,
        args: [
          '-e',
          [
            'const keys = process.argv.slice(1);',
            'console.log(JSON.stringify(Object.fromEntries(keys.map(k => [k, process.env[k] ?? null]))));',
          ].join(' '),
        ],
        env: {
          PATH: '/launcher/path',
          ATEAM_CONVERSATION_ID: 'wrong-from-launcher',
        },
      },
      ateamEnv: {
        [ATEAM_CONVERSATION_ID_ENV]: 'conv-shim',
        [ATEAM_AGENT_ID_ENV]: 'agent-shim',
        [ATEAM_SERVER_URL_ENV]: 'https://ateam.example.test',
        [ATEAM_AUTH_TOKEN_ENV]: 'tok-shim',
      },
      daemonSocketPath: '/tmp/ateam.sock',
    });
    handles.push(handle);

    const shimPath = join(handle.binDir, 'ateam');
    const out = execFileSync(
      shimPath,
      [
        ATEAM_CONVERSATION_ID_ENV,
        ATEAM_AGENT_ID_ENV,
        ATEAM_SERVER_URL_ENV,
        ATEAM_AUTH_TOKEN_ENV,
        ATEAM_DAEMON_SOCKET_ENV,
        ATEAM_LAST_DELIVERED_SEQ_FILE_ENV,
        'PATH',
      ],
      {
        encoding: 'utf-8',
        env: { PATH: '/usr/bin:/bin' },
      },
    );

    expect(JSON.parse(out)).toMatchObject({
      [ATEAM_CONVERSATION_ID_ENV]: 'conv-shim',
      [ATEAM_AGENT_ID_ENV]: 'agent-shim',
      [ATEAM_SERVER_URL_ENV]: 'https://ateam.example.test',
      [ATEAM_AUTH_TOKEN_ENV]: 'tok-shim',
      [ATEAM_DAEMON_SOCKET_ENV]: '/tmp/ateam.sock',
      [ATEAM_LAST_DELIVERED_SEQ_FILE_ENV]: handle.lastDeliveredSeqPath,
      PATH: '/launcher/path',
    });
    expect(handle.ateamShimEnvPresence).toEqual({
      all_present: true,
      present_keys: [
        ATEAM_CONVERSATION_ID_ENV,
        ATEAM_AGENT_ID_ENV,
        ATEAM_SERVER_URL_ENV,
        ATEAM_AUTH_TOKEN_ENV,
      ],
      missing_keys: [],
    });
  });

  it.each(['ateam', 'ateam', 'ateam'])(
    'removes an ambient conversation when launching the %s AgentSlot shim',
    async (command) => {
      const handle = await prepareSpawnFiles({
        runtimeScope: { kind: 'agent', agent_id: 'agent-shim' },
        agentId: 'agent-shim',
        systemPromptText: 'agent scoped system prompt',
        ateamCli: {
          command: process.execPath,
          args: [
            '-e',
            `console.log(JSON.stringify({ conversation: process.env.${ATEAM_CONVERSATION_ID_ENV} ?? null, agent: process.env.${ATEAM_AGENT_ID_ENV} ?? null }))`,
          ],
          env: {
            [ATEAM_CONVERSATION_ID_ENV]: 'legacy-launcher-target',
          },
        },
        ateamEnv: {
          [ATEAM_AGENT_ID_ENV]: 'agent-shim',
          [ATEAM_SERVER_URL_ENV]: 'https://ateam.example.test',
          [ATEAM_AUTH_TOKEN_ENV]: 'tok-shim',
        },
      });
      handles.push(handle);

      const out = execFileSync(join(handle.binDir, command), [], {
        encoding: 'utf-8',
        env: {
          PATH: '/usr/bin:/bin',
          [ATEAM_CONVERSATION_ID_ENV]: 'inherited-parent-target',
        },
      });
      expect(JSON.parse(out)).toEqual({
        conversation: null,
        agent: 'agent-shim',
      });
      expect(handle.ateamShimEnvPresence).toEqual({
        all_present: true,
        present_keys: [
          ATEAM_AGENT_ID_ENV,
          ATEAM_SERVER_URL_ENV,
          ATEAM_AUTH_TOKEN_ENV,
        ],
        missing_keys: [],
      });
    },
  );
});
