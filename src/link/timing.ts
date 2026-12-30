// Time and waiting, passed in so that tests can move them.

export interface Timing {
  /** What the clock says, for people and for the other node. Somebody can put it back or forward. */
  now(): number;
  /** Only grows, whatever happens to the clock. For how long something takes, and when it is due. */
  steady(): number;
  /** Resolves after `ms`, or as soon as `signal` is aborted. Never rejects. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

export const realTiming: Timing = {
  now: Date.now,
  steady: () => performance.now(),
  wait: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', end);
        resolve();
      };
      const timer = setTimeout(end, ms);
      signal.addEventListener('abort', end, { once: true });
    }),
};

/**
 * From the end of a visit to the beginning of the next one, and between a visit and anything that passes on the wake
 * signal. There are lines that lose a connection which begins within a second after something has passed on another one.
 * The last packet leaves some milliseconds after Home has closed, so it is a little more than that second.
 */
export const DISTANCE_MS = 1200;

/** Wakes whoever waits. The waiter looks for itself what has changed. */
export class Bell {
  #waiting = new Set<() => void>();

  ring(): void {
    const waiting = this.#waiting;
    this.#waiting = new Set();
    for (const wake of waiting) wake();
  }

  /** Resolves at the next ring, or as soon as `signal` is aborted. */
  next(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const end = () => {
        signal.removeEventListener('abort', end);
        this.#waiting.delete(end);
        resolve();
      };
      this.#waiting.add(end);
      signal.addEventListener('abort', end, { once: true });
    });
  }
}

/** A bell for one who may be busy: a ring that nobody waited for ends the next wait. */
export class Alarm {
  readonly #bell = new Bell();
  #rung = false;

  ring(): void {
    this.#rung = true;
    this.#bell.ring();
  }

  /** `ms` is `null` when only a ring or `signal` ends it. */
  async wait(
    ms: number | null,
    timing: Timing,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.#rung) {
      await (ms === null
        ? this.#bell.next(signal)
        : ringOrTime(this.#bell, ms, timing, signal));
    }
    this.#rung = false;
  }
}

/** The bell or the time, whichever is first. Leaves nothing behind. */
export async function ringOrTime(
  bell: Bell,
  ms: number,
  timing: Timing,
  signal: AbortSignal,
): Promise<void> {
  const over = new AbortController();
  const either = AbortSignal.any([signal, over.signal]);
  try {
    await Promise.race([bell.next(either), timing.wait(ms, either)]);
  } finally {
    over.abort();
  }
}
