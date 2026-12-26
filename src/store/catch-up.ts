// Waiting for the peer. See the Home-Facade API, section 11.3 and amendments 1 and 2.
import type { Id } from '#altay/contract/ids.ts';

export const CATCH_UP_MS = 5000;
export const RETRY_AFTER_SECONDS = 60;

/** Set by the link. Resolves to true once this node has everything the peer had when it was called. */
export type CatchUp = () => Promise<boolean>;

export type CatchUpOptions = {
  isPaired: () => boolean;
  clock: () => number;
  limit?: number;
};

export class CatchUps {
  readonly #isPaired: () => boolean;
  readonly #clock: () => number;
  readonly #limit: number;
  #run: CatchUp | null = null;
  #step = 0;
  /** Which device got `behind` for which path, and when. In memory only. */
  readonly #refused = new Map<string, number>();
  #since = -Infinity;

  constructor({ isPaired, clock, limit = CATCH_UP_MS }: CatchUpOptions) {
    this.#isPaired = isPaired;
    this.#clock = clock;
    this.#limit = limit;
  }

  /** What was heard from an earlier peer does not count for the next one. */
  set(run: CatchUp | null): void {
    this.#run = run;
    this.#since = -Infinity;
  }

  /** When the last catching up that succeeded began. */
  get since(): number {
    return this.#since;
  }

  /** True also without a peer: then there is nothing to wait for. */
  async now(): Promise<boolean> {
    if (!this.#isPaired()) {
      this.#refused.clear();
      return true;
    }
    if (this.#run === null) return false;
    const run = this.#run;
    const since = this.#clock();
    const step = ++this.#step;
    if (!await within(run, this.#limit)) return false;
    // Another link has taken over meanwhile. What the old one heard says nothing about its peer.
    if (this.#run !== run) return false;
    this.#since = Math.max(this.#since, since);
    // Only what was refused before the peer was asked is settled by its answer.
    for (const [who, when] of this.#refused) {
      if (when < step) this.#refused.delete(who);
    }
    return true;
  }

  refuse(device: Id, path: string): void {
    this.#refused.set(`${device} ${path}`, this.#step);
  }

  wasRefused(device: Id, path: string): boolean {
    return this.#refused.has(`${device} ${path}`);
  }
}

/** False when it takes too long or fails. */
async function within(run: CatchUp, limit: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), limit);
  });
  try {
    return await Promise.race([run(), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
