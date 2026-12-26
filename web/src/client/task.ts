// One thing that the person has asked for: at most once at a time, with what came of it.
import { type Problem, problemOf } from './api.ts';
import { createStore } from './state.ts';

export type TaskState = {
  busy: boolean;
  problem: Problem | null;
  /** What to say after it worked. */
  done: string | null;
};

const idle: TaskState = { busy: false, problem: null, done: null };

/** `problem`: something that is wrong from the start. */
export function createTask(problem: Problem | null = null) {
  const store = createStore<TaskState>({ ...idle, problem });

  /** `work` returns what to say, or nothing when the page changes anyway. */
  async function run(work: () => Promise<string | void>): Promise<boolean> {
    if (store.get().busy) return false;
    store.set({ ...idle, busy: true });
    try {
      store.set({ ...idle, done: await work() ?? null });
      return true;
    } catch (error) {
      store.set({ ...idle, problem: problemOf(error) });
      return false;
    }
  }

  /** Not while it runs: it would look finished. */
  function clear(): void {
    if (!store.get().busy) store.set(idle);
  }

  return { store, run, clear };
}

export type Task = ReturnType<typeof createTask>;
