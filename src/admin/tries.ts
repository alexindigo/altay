// Guessing has to be slow: after 10 wrong tries there is a pause. In memory only, because nobody outside can
// restart Altay.
import type { Timestamp } from './types.ts';

export const MAX_TRIES = 10;
export const PAUSE_MS = 15 * 60_000;
/** So many names at once are not people. */
const MAX_NAMES = 10_000;

type Counted = { tries: number; last: Timestamp };

export class Tries {
  readonly #clock: () => number;
  readonly #counted = new Map<string, Counted>();

  constructor(clock: () => number) {
    this.#clock = clock;
  }

  /**
   * Counts a try before it is checked, so that many at once do not slip through. Returns when to go on, or `null`
   * when this one may be checked. A try during the pause does not make it longer.
   */
  begin(name: string): Timestamp | null {
    const now = this.#clock();
    const found = this.#counted.get(name);
    // A clock that was set back must not lock anyone out for longer.
    const age = found === undefined ? Infinity : Math.abs(now - found.last);
    const tries = age < PAUSE_MS ? found!.tries : 0;
    if (tries >= MAX_TRIES) return found!.last + PAUSE_MS;
    this.#counted.delete(name);
    if (this.#counted.size >= MAX_NAMES) this.#dropOldest();
    this.#counted.set(name, { tries: tries + 1, last: now });
    return null;
  }

  /** The try was right, or the admin has helped. */
  forget(name: string): void {
    this.#counted.delete(name);
  }

  /** A map keeps the order of insertion, and each try inserts anew. */
  #dropOldest(): void {
    const [oldest] = this.#counted.keys();
    this.#counted.delete(oldest);
  }
}
