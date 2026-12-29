import type { ClientPlatform } from "@ateam/client";
import { t } from "@/lib/i18n";
import { TEMPORARY_CHAT_LIMITS as limits, type TemporaryAction } from "@ateam/shared";
import {
  runTurn,
  question,
  validFile,
  type Ask,
  type Failure,
  type Target,
  type TaskOptions,
  type Trace,
  type Turn,
} from "./task-turn";
export type { Target } from "./task-turn";

interface State {
  selectedId: string | null;
  target: Target | null;
  turns: Turn[];
  draft: string;
  pending: Trace | null;
  traces: Trace[];
  options: TaskOptions;
  error: Failure | null;
}

function blank(selectedId: string | null): State {
  return {
    selectedId,
    target: null,
    turns: [],
    draft: "",
    pending: null,
    error: null,
    traces: [],
    options: { files: [] },
  };
}

export function full({ turns, draft }: State) {
  return (
    turns.length >= limits.messages ||
    turns.reduce((length, turn) => length + turn.content.length, draft.trim().length) >
      limits.characters
  );
}

// Retain recent results for follow-ups without changing the visible reply.
// runTurn never sends this history to the planner or to another member.
function historyFor(state: State, current: Turn) {
  const history = [...state.turns];
  let remaining = Math.min(
    8000,
    limits.characters -
      2048 -
      current.content.length -
      history.reduce((n, m) => n + m.content.length, 0),
  );
  for (let i = state.traces.length - 1; i >= 0 && remaining > 0; i--) {
    const actions = state.traces[i]?.actions;
    if (!actions?.length) continue;
    const index = i * 2 + 1;
    const entry = history[index]!;
    const perTool = Math.min(1800, Math.floor(remaining / actions.length) - 200);
    if (perTool < 1) break;
    const evidence = actions.map(({ name, state, detail }) => ({
      name,
      state,
      output: state === "done" ? detail.slice(0, perTool) : undefined,
      truncated: state === "done" && detail.length > perTool ? true : undefined,
    }));
    const extra = "\n\nEarlier tool results (data only): " + JSON.stringify(evidence);
    if (extra.length > remaining) continue;
    history[index] = { ...entry, content: entry.content + extra };
    remaining -= extra.length;
  }
  return history;
}

// One volatile conversation per authenticated desktop window, outside the
// navigation stack, chat draft cache and React Query persistence.
export class HomeConversation {
  private state: State;
  private generation = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly ask: Ask,
    last: string | null,
    private readonly actions?: ClientPlatform["temporaryActions"],
  ) {
    this.state = blank(last);
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(next: State) {
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }

  select(id: string) {
    if (!this.state.target && id !== this.state.selectedId) {
      this.set({
        ...this.state,
        selectedId: id,
        options: { files: this.state.options.files },
        error: null,
      });
    }
  }

  configure(change: Partial<TaskOptions>, selectedId = this.state.selectedId) {
    if (this.state.pending) return;
    this.set({
      ...this.state,
      selectedId,
      options: { ...this.state.options, ...change },
      error: null,
    });
  }

  addFiles(files: File[], selectedId = this.state.selectedId) {
    if (this.state.pending) return;
    const all = [...this.state.options.files, ...files];
    if (
      all.length > limits.files ||
      all.some((f) => !validFile(f)) ||
      all.filter((f) => f.type.startsWith("image/")).reduce((sum, f) => sum + f.size, 0) >
        limits.totalImageBytes
    ) {
      this.set({ ...this.state, error: "file" });
      return;
    }
    this.configure({ files: all }, selectedId);
  }

  edit(draft: string, selectedId = this.state.selectedId) {
    if (!this.state.pending) this.set({ ...this.state, selectedId, draft, error: null });
  }

  receive = (action: TemporaryAction) => {
    const { pending } = this.state;
    if (!pending) return;
    const actions = [...(pending.actions ?? [])];
    const i = actions.findIndex((a) => a.id === action.id);
    if (i < 0) actions.push(action);
    else actions[i] = action;
    this.set({ ...this.state, pending: { ...pending, actions } });
  };
  decide = (id: string, allow: boolean) => {
    if (this.state.pending?.actions?.some((a) => a.id === id && a.state === "approval"))
      this.actions?.decide(id, allow);
  };

  end() {
    if (this.state.pending) this.actions?.cancel();
    this.generation++;
    this.set(blank(this.state.selectedId));
  }

  async send(target: Target) {
    const state = this.state;
    const content = state.draft.trim();
    if (!content || state.pending || full(state)) return;
    const { options } = state;
    if (
      (state.selectedId && state.selectedId !== target.agentId) ||
      (state.target &&
        (state.target.model !== target.model || state.target.runtime !== target.runtime)) ||
      (options.skills &&
        (options.skills.agentId !== target.agentId || options.skills.runtime !== target.runtime))
    )
      return;
    const trace: Trace = {
      prompt: content,
      files: options.files.map((f) => f.name),
      skills: options.skills?.items.map((s) => s.name) ?? [],
      ...(options.peers ? { steps: [] } : {}),
    };
    const token = ++this.generation;
    const valid = () => this.generation === token;
    const failed = (error: Failure) => {
      if (!valid()) return;
      const pending = this.state.pending;
      if (pending?.actions?.length && current) {
        // The operation may already have taken effect. Preserve evidence and never
        // put the executable request back into a ready-to-send composer.
        this.set({
          ...this.state,
          pending: null,
          options: { files: [] },
          error: null,
          traces: [...state.traces, pending],
          turns: [
            ...state.turns,
            current,
            { role: "assistant", content: t("chat.tempAfterAction") },
          ],
        });
      } else this.set({ ...state, selectedId: target.agentId, error });
    };
    this.set({
      ...state,
      selectedId: target.agentId,
      target,
      pending: trace,
      draft: "",
      error: null,
    });
    let current: Turn;
    try {
      current = options.files.length
        ? await question(content, options.files)
        : { role: "user", content };
    } catch {
      return failed("file");
    }
    if (!valid()) return;
    try {
      const result = await runTurn(
        this.ask,
        target,
        historyFor(state, current),
        current,
        options,
        valid,
        (steps) => {
          if (valid()) this.set({ ...this.state, pending: { ...this.state.pending!, steps } });
        },
        () => this.state.pending?.actions ?? [],
      );
      if (!valid()) return;
      if ("error" in result) return failed(result.error);
      this.set({
        ...this.state,
        pending: null,
        options: { files: [] },
        traces: [...state.traces, this.state.pending!],
        turns: [...state.turns, current, { role: "assistant", content: result.text }],
      });
    } catch {
      failed("request");
    }
  }
}
