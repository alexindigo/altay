// Guessing has to be slow: after 10 wrong tries there is a pause. In memory only, because nobody outside can
// restart Altay.
import { createHash } from 'node:crypto';
import type { Timestamp } from './types.ts';

export const MAX_TRIES = 10;
export const PAUSE_MS = 15 * 60_000;
/**
 * Every try that counts costs a slow hash, one after the other. So not even a fast computer gets near this many names
 * before the first ones are forgotten.
 */
const MAX_NAMES = 50_000;

type Counted = { tries: number; last: Timestamp };

/**
 * All names count in the same way, whether anyone has them or not, so that the answer does not tell. No name ever makes
 * room for another one: a stranger could end a pause like that.
 */
export class Tries {
  readonly #clock: () => number;
  readonly #most: number;
  readonly #tries: number;
  /** By the hash of the name, because a name can be long. */
  readonly #counted = new Map<string, Counted>();

  /** `names`: how many it remembers. `tries`: how many wrong ones each has before the pause. */
  constructor(
    clock: () => number,
    { names = MAX_NAMES, tries = MAX_TRIES } = {},
  ) {
    this.#clock = clock;
    this.#most = names;
    this.#tries = tries;
  }

  /** When to go on, or `null` when there is no pause. */
  pausedUntil(name: string): Timestamp | null {
    const found = this.#find(keyOf(name));
    return found !== undefined && found.tries >= this.#tries
      ? found.last + PAUSE_MS
      : null;
  }

  /**
   * Counts a try before it is checked, so that many at once do not slip through. Returns when to go on, or `null`
   * when this one may be checked. A try during the pause does not make it longer.
   */
  begin(name: string): Timestamp | null {
    const paused = this.pausedUntil(name);
    if (paused !== null) return paused;
    const key = keyOf(name);
    const tries = this.#find(key)?.tries ?? 0;
    const full = tries === 0 ? this.#fullUntil() : null;
    if (full !== null) return full;
    this.#counted.set(key, { tries: tries + 1, last: this.#clock() });
    return null;
  }

  /** The try was right, or the admin has helped. */
  forget(name: string): void {
    this.#counted.delete(keyOf(name));
  }

  /** What still counts under this name. */
  #find(key: string): Counted | undefined {
    const found = this.#counted.get(key);
    if (found === undefined) return undefined;
    const now = this.#clock();
    // A clock that was set back must not lock anyone out for longer.
    found.last = Math.min(found.last, now);
    if (now - found.last < PAUSE_MS) return found;
    this.#counted.delete(key);
    return undefined;
  }

  /** `null` when there is room for one more name. Otherwise when the oldest one is forgotten. */
  #fullUntil(): Timestamp | null {
    if (this.#counted.size < this.#most) return null;
    let oldest = Infinity;
    for (const key of [...this.#counted.keys()]) {
      oldest = Math.min(oldest, this.#find(key)?.last ?? Infinity);
    }
    return this.#counted.size < this.#most ? null : oldest + PAUSE_MS;
  }
}

function keyOf(name: string): string {
  return createHash('sha256').update(name).digest('base64');
}
