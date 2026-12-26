// One value with listeners. The plain modules own their state with it, and views only read it.

export type Store<T> = {
  get(): T;
  set(next: T): void;
  subscribe(listener: (value: T) => void): () => void;
};

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      for (const listener of [...listeners]) listener(next);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `next`, but with every part that has not changed taken from `previous`, so that views leave it alone. */
export function keepSame<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (!isPlain(previous) || !isPlain(next)) return next;
  if (Array.isArray(previous) !== Array.isArray(next)) return next;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(previous).length;
  const merged: Record<string, unknown> = {};
  for (const key of keys) {
    merged[key] = keepSame(previous[key], next[key]);
    same &&= key in previous && Object.is(merged[key], previous[key]);
  }
  if (same) return previous as T;
  return (Array.isArray(next) ? keys.map((key) => merged[key]) : merged) as T;
}
