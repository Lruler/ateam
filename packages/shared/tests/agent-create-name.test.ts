import { describe, expect, it } from 'vitest';
import { CreateAgentInputSchema } from '../src/index.js';

describe('agent creation display name', () => {
  it.each(['前端助手', 'Fe 前', 'FE Assistant', '2号助手'])(
    'preserves a display name separately from its address: %s',
    (displayName) => {
      expect(
        CreateAgentInputSchema.parse({
          name: 'agent-generated',
          display_name: `  ${displayName}  `,
          runtime: 'claude',
        }),
      ).toEqual({ name: 'agent-generated', display_name: displayName, runtime: 'claude' });
    },
  );

  it('keeps existing handle-only create requests compatible', () => {
    expect(CreateAgentInputSchema.parse({ name: 'alice', runtime: 'claude' })).toEqual({
      name: 'alice',
      runtime: 'claude',
    });
  });

  it.each(['', '  ', 'x'.repeat(65), '前'.repeat(65), '前\u0000端', '前\u2028端', null])(
    'rejects an invalid explicit display name: %j',
    (displayName) => {
      expect(
        CreateAgentInputSchema.safeParse({
          name: 'agent-generated',
          display_name: displayName,
          runtime: 'claude',
        }).success,
      ).toBe(false);
    },
  );
});
