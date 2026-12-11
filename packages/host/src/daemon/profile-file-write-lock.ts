// Editor and CLI writes can reach the same profile through different endpoints.
const pending = new Map<string, Promise<unknown>>();

export async function withProfileFileWrite<T>(home: string, run: () => Promise<T>): Promise<T> {
  const head = pending.get(home) ?? Promise.resolve();
  const next = head.catch(() => {}).then(run);
  pending.set(home, next);
  try {
    return await next;
  } finally {
    if (pending.get(home) === next) pending.delete(home);
  }
}
