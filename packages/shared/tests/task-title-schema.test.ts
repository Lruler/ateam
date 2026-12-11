import { describe, expect, it } from 'vitest';
import {
  MessageDelegationInputSchema,
  MessageDelegationResultSchema,
  TaskTitleSchema,
} from '../src/api/index.js';

// The title single-line invariant lives in exactly one authority
// (TaskTitleSchema), shared by create + both edit paths, so CLI `--title` and
// the UI textarea normalize identically. These falsify that contract without
// mirroring the regex: they pin observable normalization, not its shape.
describe('TaskTitleSchema — single-line title invariant', () => {
  it('trims and collapses interior whitespace (incl. newlines/tabs) to single spaces', () => {
    expect(TaskTitleSchema.parse('  foo\n\tbar  ')).toBe('foo bar');
    expect(TaskTitleSchema.parse('a\n\n\nb')).toBe('a b');
    expect(TaskTitleSchema.parse('keep single spaces')).toBe('keep single spaces');
  });

  it('rejects an all-whitespace title as empty', () => {
    expect(TaskTitleSchema.safeParse('   \n\t  ').success).toBe(false);
    expect(TaskTitleSchema.safeParse('').success).toBe(false);
  });

  it('measures the length cap on the canonical (collapsed) form, not raw', () => {
    // Raw far exceeds the cap purely through a whitespace run; canonical is short → valid.
    const raw = `foo${' '.repeat(600)}bar`;
    expect(TaskTitleSchema.parse(raw)).toBe('foo bar');
    // A canonical form over the cap is still rejected.
    expect(TaskTitleSchema.safeParse('x'.repeat(201)).success).toBe(false);
    expect(TaskTitleSchema.parse('x'.repeat(200))).toHaveLength(200);
    expect(TaskTitleSchema.parse('😀'.repeat(100))).toBe('😀'.repeat(100));
    expect(TaskTitleSchema.safeParse('😀'.repeat(101)).success).toBe(false);
  });
});

describe('group message delegation', () => {
  it('accepts 1–12 different assignees and canonicalizes each title', () => {
    const assignments = Array.from({ length: 12 }, (_, n) => ({
      agent_id: String(n),
      title: '  map\n route  ',
    }));
    expect(MessageDelegationInputSchema.parse({ assignments }).assignments[0]?.title).toBe(
      'map route',
    );
    for (const invalid of [
      [],
      [...assignments, { agent_id: 'more', title: 'extra' }],
      [assignments[0], assignments[0]],
    ]) {
      expect(MessageDelegationInputSchema.safeParse({ assignments: invalid }).success).toBe(false);
    }
  });

  it('keeps a failed original receipt after reassignment to a person', () => {
    const record = {
      agent_id: 'original',
      task_id: 'task',
      task_number: 3,
      assignee_agent_id: null,
      assignee_user_id: 'new-owner',
      title: 'Check sources',
      status: 'todo',
      created: false,
      delivery: 'failed',
    };
    expect(MessageDelegationResultSchema.parse({ assignments: [record] }).assignments).toEqual([
      record,
    ]);
  });
});
