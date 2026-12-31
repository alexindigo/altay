// What a page has read from Home.
import { ApiError, type Problem, problemOf } from './api.ts';
import { createStore, keepSame } from './state.ts';

export type Loaded<T> = { data: T | null; problem: Problem | null };

/** So long a poll waits for the answer before it. After that nothing may come any more. */
export const PATIENCE = 30_000;

export function createResource<T>(
  read: () => Promise<T>,
  now: () => number = Date.now,
) {
  const store = createStore<Loaded<T>>({ data: null, problem: null });
  /** The last question, and when it was asked. */
  let latest = 0;
  let askedAt = 0;
  /** Up to this question everything is answered, or does not count any more. */
  let settled = 0;

  /** An answer counts unless a later question has its answer already, so a slow Home is heard too. */
  async function load(): Promise<void> {
    const mine = ++latest;
    askedAt = now();
    try {
      const data = await read();
      if (mine > settled) take(mine, data);
    } catch (error) {
      if (mine <= settled) return;
      settled = mine;
      const problem = problemOf(error);
      // What is on the page stays there while Home does not answer. What was removed does not.
      const gone = error instanceof ApiError && problem.code === 'not_found';
      store.set({ data: gone ? null : store.get().data, problem });
    }
  }

  /** From time to time: not while an answer is still to be expected. */
  async function poll(): Promise<void> {
    if (latest === settled || now() - askedAt >= PATIENCE) await load();
  }

  /** What is on its way is about the time before. */
  function expire(): void {
    settled = latest;
  }

  function take(answered: number, data: T): void {
    settled = answered;
    store.set({ data: keepSame(store.get().data, data), problem: null });
  }

  /** The state after a change, from the answer to that change. */
  function accept(data: T): void {
    take(latest, data);
  }

  return { store, load, poll, expire, accept };
}

export type Resource<T> = ReturnType<typeof createResource<T>>;
