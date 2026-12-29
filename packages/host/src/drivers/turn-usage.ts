import { TurnTokenUsageSchema, type TurnTokenUsage } from '@ateam/shared';

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function optionalModel(model: unknown) {
  return typeof model === 'string' && /^[a-zA-Z0-9_.: +@/-]{1,128}$/.test(model) ? { model } : {};
}
function checked(usage: unknown): TurnTokenUsage | undefined {
  const result = TurnTokenUsageSchema.safeParse(usage);
  return result.success ? result.data : undefined;
}

/** Claude's result is already per turn. Assistant frames can repeat a message
 * and contain preliminary usage, so never add those to the result. */
export function claudeTurnUsage(frame: Record<string, unknown>): TurnTokenUsage | undefined {
  const u = frame.usage as Record<string, unknown> | undefined;
  if (!u || count(u.input_tokens) === undefined) return;
  const read = count(u.cache_read_input_tokens);
  const write = count(u.cache_creation_input_tokens);
  if (
    (u.cache_read_input_tokens != null && read === undefined) ||
    (u.cache_creation_input_tokens != null && write === undefined)
  )
    return;
  const models =
    frame.modelUsage && typeof frame.modelUsage === 'object' ? Object.keys(frame.modelUsage) : [];
  return checked({
    source: 'claude',
    ...optionalModel(models.length === 1 ? models[0] : undefined),
    input_tokens: Number(u.input_tokens) + (read ?? 0) + (write ?? 0),
    output_tokens: u.output_tokens,
    cached_input_tokens: read,
    cache_write_tokens: write,
  });
}

type CodexCounts = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningOutputTokens?: number;
};
function codexCounts(raw: unknown): CodexCounts | undefined {
  if (!raw || typeof raw !== 'object') return;
  const c = raw as CodexCounts;
  if (count(c.inputTokens) === undefined || count(c.outputTokens) === undefined) return;
  return {
    inputTokens: c.inputTokens,
    outputTokens: c.outputTokens,
    cachedInputTokens: count(c.cachedInputTokens),
    cacheWriteInputTokens: count(c.cacheWriteInputTokens),
    reasoningOutputTokens: count(c.reasoningOutputTokens),
  };
}

/** Codex publishes a thread total and a last-request snapshot, potentially
 * many times between turn/started and turn/completed. On resume the total
 * includes older turns: infer the starting point from the first last value. */
export class CodexTurnUsage {
  private current?: { id: string; start: CodexCounts; latest: CodexCounts };
  private previous?: CodexCounts;
  model?: string;

  observe(id: string, raw: unknown) {
    const snapshot = raw as { total?: unknown; last?: unknown } | undefined;
    const total = codexCounts(snapshot?.total);
    const last = codexCounts(snapshot?.last);
    if (!total || !last) return;
    const previous = this.previous;
    if (
      previous &&
      total.inputTokens === previous.inputTokens &&
      total.outputTokens === previous.outputTokens
    )
      return;
    if (this.current?.id === id) {
      if (
        total.inputTokens < this.current.latest.inputTokens ||
        total.outputTokens < this.current.latest.outputTokens
      )
        return;
      this.current.latest = total;
    } else {
      const start = subtract(total, last);
      if (start.inputTokens < 0 || start.outputTokens < 0) return;
      this.current = { id, start, latest: total };
    }
    this.previous = total;
  }

  finish(id: unknown): TurnTokenUsage | undefined {
    const current = this.current;
    this.current = undefined;
    if (!current || id !== current.id) return;
    const diff = subtract(current.latest, current.start);
    return checked({
      source: 'codex',
      ...optionalModel(this.model),
      input_tokens: diff.inputTokens,
      output_tokens: diff.outputTokens,
      cached_input_tokens: diff.cachedInputTokens,
      cache_write_tokens: diff.cacheWriteInputTokens,
      reasoning_tokens: diff.reasoningOutputTokens,
    });
  }
}
function subtract(a: CodexCounts, b: CodexCounts): CodexCounts {
  const delta = (x?: number, y?: number) =>
    x === undefined || y === undefined ? undefined : x - y;
  return {
    inputTokens: a.inputTokens - b.inputTokens,
    outputTokens: a.outputTokens - b.outputTokens,
    cachedInputTokens: delta(a.cachedInputTokens, b.cachedInputTokens),
    cacheWriteInputTokens: delta(a.cacheWriteInputTokens, b.cacheWriteInputTokens),
    reasoningOutputTokens: delta(a.reasoningOutputTokens, b.reasoningOutputTokens),
  };
}
