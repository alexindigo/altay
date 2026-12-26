// What a page has read from Home.
import { ApiError, type Problem, problemOf } from './api.ts';
import { createStore, keepSame } from './state.ts';

export type Loaded<T> = { data: T | null; problem: Problem | null };

export function createResource<T>(read: () => Promise<T>) {
  const store = createStore<Loaded<T>>({ data: null, problem: null });
  let latest = 0;

  /** The newest answer. Older ones that arrive late are ignored. */
  async function load(): Promise<void> {
    const mine = ++latest;
    try {
      const data = await read();
      if (mine === latest) accept(data);
    } catch (error) {
      if (mine !== latest) return;
      const problem = problemOf(error);
      // What is on the page stays there while Home does not answer. What was removed does not.
      const gone = error instanceof ApiError && problem.code === 'not_found';
      store.set({ data: gone ? null : store.get().data, problem });
    }
  }

  /** The state after a change, from the answer to that change. */
  function accept(data: T): void {
    latest++;
    store.set({ data: keepSame(store.get().data, data), problem: null });
  }

  return { store, load, accept };
}

export type Resource<T> = ReturnType<typeof createResource<T>>;
