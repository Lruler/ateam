/**
 * CLI contract for `ateam message history` anchors.
 *
 * #task:1316 changed the common no-anchor call from a validation
 * failure into "read the latest window". Multiple anchors remain a
 * fail-loud input error.
 *
 * `--target` is required independently of all of that (#task:2021 P4-4) and is
 * therefore present on every call here: the absent-target refusal is asserted
 * against the real subprocess in `tests/subprocess/`, where a local refusal can
 * also be shown to have sent nothing.
 */
import { describe, expect, it } from 'vitest';
import { findCommand } from '../src/commands/index.js';
import type { CliEnv } from '../src/env.js';
import type { ParsedArgs } from '../src/parse.js';
import type { CliError } from '../src/errors.js';

interface ReadHistoryCall {
  target: string;
  before_seq?: number;
  after_seq?: number;
  around_message_id?: string;
  include_content: boolean;
  include_system: boolean;
  limit: number;
}

function fakeReadHistoryClient(): {
  client: {
    readHistory: (
      input: ReadHistoryCall,
    ) => Promise<{ target: { thread_root_id: null }; messages: [] }>;
  };
  capture: () => ReadHistoryCall | null;
} {
  let last: ReadHistoryCall | null = null;
  return {
    capture: () => last,
    client: {
      readHistory: async (input) => {
        last = input;
        return { target: { thread_root_id: null }, messages: [] };
      },
    },
  };
}

const env: CliEnv = {
  conversationId: 'conv',
  slot: 'conversation',
  agentId: 'agent',
  serverUrl: 'http://localhost',
  authToken: 'tok',
};

function parsedArgs(flags: Record<string, string | string[]>): ParsedArgs {
  return { flags, positional: [], rest: [] } as ParsedArgs;
}

const history = findCommand('message', 'history')!;

describe('message history latest-window default', () => {
  it('omits anchor fields when no anchor flag is supplied', async () => {
    const { client, capture } = fakeReadHistoryClient();
    await history.run({
      env,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      client: client as any,
      args: parsedArgs({ target: '#conv:Conversation0001' }),
    });

    expect(capture()).toEqual({
      // Total, not conditional: a read names one stream, so the address is on
      // every call and only the ANCHOR is optional (#task:2021 P4-4).
      target: '#conv:Conversation0001',
      include_content: false,
      include_system: true,
      limit: 50,
    });
  });

  it('still rejects multiple anchors', async () => {
    let caught: unknown;
    try {
      await history.run({
        env,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        client: {
          readHistory: async () => ({ target: { thread_root_id: null }, messages: [] }),
        } as any,
        args: parsedArgs({
          target: '#conv:Conversation0001',
          'before-seq': '10',
          'after-seq': '1',
        }),
      });
    } catch (e) {
      caught = e;
    }
    const err = caught as CliError;
    expect(err.code).toBe('validation_error');
    expect(err.message).toContain('at most one');
    expect(err.message).toContain('latest window');
  });
});

describe('history context view', () => {
  const coords = {
    workspace_id: 'w',
    conversation_id: 'Conversation0001',
    channel_id: 'Conversation0001',
    conversation_placement_kind: 'workspace',
    conversation_roster_policy: 'open',
  };
  const target = { ...coords, title: 'review', thread_root_id: null };
  const dto = {
    target,
    anchor: { type: 'head' },
    limit: 50,
    include_system: true,
    include_content: true,
    has_more_before: true,
    has_more_after: false,
    messages: [1, 2].map((seq) => ({
      message_ref: { ...coords, id: 'msg' + seq, seq, created_at: 222 + seq },
      snippet: 'same',
      content: 'same\n原文',
      sender: null,
      metadata: { quote: { preview: 'old' } },
      options: {
        mode: 'single',
        items: [
          { id: 'one', label: 'one' },
          { id: 'two', label: 'two' },
        ],
      },
      answer: null,
      reactions: [{ emoji: '👍', count: 1, viewer_reacted: true }],
      attachments: [{ id: 'a', filename: 'a.txt', content_type: 'text/plain', size: 12 }],
      future_field: { nested: true },
    })),
  };
  function read(data: unknown, view?: string) {
    return history.run({
      env,
      client: { readHistory: async () => data } as never,
      args: parsedArgs({ target: '#conv:Conversation0001', ...(view ? { view } : {}) }),
    });
  }
  it('keeps the default DTO, round trips the compact result, preserving future and mutable fields', async () => {
    const original = structuredClone(dto);
    expect(await read(dto)).toStrictEqual(original);
    const out = (await read(dto, 'context')) as typeof dto & {
      format: string;
      message_ref_inherits_target: Array<keyof typeof coords>;
    };
    expect(out.format).toBe('history.v1');
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(dto).length);
    expect(out.messages[0]?.message_ref).not.toHaveProperty('conversation_id');
    const { format: _, message_ref_inherits_target: fields, ...expanded } = structuredClone(out);
    const inherited = Object.fromEntries(fields.map((k) => [k, expanded.target[k]]));
    for (const m of expanded.messages) Object.assign(m.message_ref, inherited);
    expect(expanded).toStrictEqual(original);
    expect(dto).toStrictEqual(original);
  });
  it('does not invent a missing coordinate, rewrite mismatched references or grow empty results', async () => {
    for (const value of ['other', undefined]) {
      const copy = structuredClone(dto);
      Object.assign(copy.messages[1]!.message_ref, { channel_id: value });
      expect(await read(copy, 'context')).toBe(copy);
    }
    const empty = { ...dto, messages: [] };
    expect(await read(empty, 'context')).toBe(empty);
    await expect(read(dto, 'contents')).rejects.toMatchObject({ code: 'validation_error' });
  });
});
