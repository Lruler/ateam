import { describe, expect, it } from 'vitest';
import { MessageOptionsSchema, MessageAnswerInputSchema } from '../src/api/message-options.js';
const items = [
  { id: 'test', label: 'Test first' },
  { id: 'full', label: 'Full regression' },
];
describe('message answer options contract', () => {
  it('keeps author-chosen ids stable while trimming labels', () => {
    expect(
      MessageOptionsSchema.parse({
        mode: 'multi',
        items: [{ id: 'test', label: ' Test first ' }, items[1]],
      }).items,
    ).toEqual(items);
  });
  it.each([
    { mode: 'single', items: [items[0]] },
    { mode: 'single', items: [items[0], items[0]] },
    { mode: 'single', items: [items[0], { id: 'bad id', label: 'B' }] },
    {
      mode: 'multi',
      items: Array.from({ length: 11 }, (_, i) => ({ id: `v${i}`, label: 'Choice' })),
    },
  ])('refuses ambiguous or unbounded declarations: %j', (value) => {
    expect(MessageOptionsSchema.safeParse(value).success).toBe(false);
  });
  it('requires an actual answer and bounds other text', () => {
    expect(MessageAnswerInputSchema.safeParse({}).success).toBe(false);
    expect(MessageAnswerInputSchema.safeParse({ other: '  ' }).success).toBe(false);
    expect(MessageAnswerInputSchema.safeParse({ other: 'x'.repeat(501) }).success).toBe(false);
    expect(MessageAnswerInputSchema.parse({ other: '  clarify first ' })).toEqual({
      other: 'clarify first',
    });
  });
});
