/** One presentation priority for rendering, read cursors and notification focus.
 * Lower-priority URL state can remain present as a return destination. */
export function selectSecondarySurface(input: {
  agent: boolean;
  human: boolean;
  settings: boolean;
  task: boolean;
  conversation: boolean;
  thread: boolean;
}) {
  for (const kind of [
    "agent",
    "human",
    "settings",
    "task",
    "conversation",
    "thread",
  ] as const) {
    if (input[kind]) return kind;
  }
  return "none";
}
