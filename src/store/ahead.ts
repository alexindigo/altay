// Work on many values with several under way at once. Each step of the crypto waits for another thread, so
// thousands of items one after the other are mostly waiting.
import { setImmediate } from 'node:timers';

export type Bounds = {
  /** Results that are not taken yet, finished or not. */
  count: number;
  /** Nothing more begins while the values under way have this size together. */
  bytes: number;
};

/** More at once is hardly faster, and other requests wait longer. Large photos must not fill the memory. */
export const BOUNDS: Bounds = { count: 8, bytes: 4 * 1024 * 1024 };

/**
 * The results in the order of `values`, and the first error in that order. Whoever stops early leaves work behind
 * that still ends: after its first `await`, `work` must not use anything that is closed then.
 */
export async function* ahead<T, R>(
  values: Iterable<T>,
  sizeOf: (value: T) => number,
  work: (value: T) => Promise<R>,
  bounds: Bounds = BOUNDS,
): AsyncGenerator<R> {
  const rest = values[Symbol.iterator]();
  const begun: { size: number; result: Promise<R> }[] = [];
  let bytes = 0;
  let next = rest.next();
  while (true) {
    while (
      !next.done && begun.length < bounds.count && bytes < bounds.bytes
    ) {
      const size = sizeOf(next.value);
      const result = work(next.value);
      // Its error counts when its turn comes. If nobody gets that far, it must not end the program.
      result.catch(() => {});
      begun.push({ size, result });
      bytes += size;
      next = rest.next();
    }
    const first = begun.shift();
    if (first === undefined) return;
    yield await first.result;
    bytes -= first.size;
    // The last few are no burden, and neither is a small calendar.
    if (!next.done) await turnOfOthers();
  }
}

/** Results that are ready would otherwise be used up in one go, while every other request waits. */
function turnOfOthers(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
