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

export function createTask() {
  const store = createStore<TaskState>(idle);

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

  return { store, run, clear: () => store.set(idle) };
}

export type Task = ReturnType<typeof createTask>;
