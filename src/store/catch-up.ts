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
  #link = 0;
  /** Counts the questions to the peer. */
  #step = 0;
  /** The latest question that was answered. */
  #answered = 0;
  /** Which device got `behind` for which path, and when it had asked. In memory only. */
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
    this.#link++;
    this.#since = -Infinity;
    this.#answered = 0;
  }

  /** When the last catching up that succeeded began. */
  get since(): number {
    return this.#since;
  }

  /** Marks the arrival of a request. Only questions after it can settle the request. */
  get asked(): number {
    return this.#step;
  }

  /**
   * Has this node everything that the peer had when the request arrived? True also when another request
   * asked and got the answer, and without a peer: then there is nothing to wait for.
   */
  isSettled(asked: number): boolean {
    return !this.#isPaired() || this.#answered > asked;
  }

  /** Asks the peer. Whether it succeeded is judged when it ends, not by its own answer alone. */
  async now(): Promise<boolean> {
    const { asked } = this;
    if (this.#isPaired() && this.#run !== null) await this.#ask(this.#run);
    if (!this.#isPaired()) this.#refused.clear();
    return this.isSettled(asked);
  }

  async #ask(run: CatchUp): Promise<void> {
    const since = this.#clock();
    const step = ++this.#step;
    const link = this.#link;
    if (!await within(run, this.#limit)) return;
    // Another link has taken over meanwhile. What the old one heard says nothing about its peer.
    if (this.#link !== link) return;
    this.#since = Math.max(this.#since, since);
    this.#answered = Math.max(this.#answered, step);
    for (const [who, asked] of this.#refused) {
      if (asked < step) this.#refused.delete(who);
    }
  }

  /**
   * Remembers that a request got `behind`. Returns false, and remembers nothing, when it is settled or
   * no longer `isBehind`. Nothing can happen between that check and the refusal: there is no `await`.
   */
  refuse(
    device: Id,
    path: string,
    asked: number,
    isBehind: () => boolean,
  ): boolean {
    if (this.isSettled(asked) || !isBehind()) return false;
    const who = `${device} ${path}`;
    this.#refused.set(who, Math.max(asked, this.#refused.get(who) ?? 0));
    return true;
  }

  wasRefused(device: Id, path: string): boolean {
    return this.#isPaired() && this.#refused.has(`${device} ${path}`);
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
