// Waiting for the peer. See the Home-Facade API, section 11.3 and amendments 1 and 2.
import type { Id } from '#altay/contract/ids.ts';
import { within } from '#altay/net/settled.ts';

export const CATCH_UP_MS = 5000;
export const RETRY_AFTER_SECONDS = 60;

/** Set by the link. */
export type CatchUp = () => {
  /** True once this node has everything the peer had when it was called, whenever that is. */
  done: Promise<boolean>;
  /** Can it be so soon that a read may wait for it? */
  isSoon: boolean;
};

type Question = {
  done: Promise<boolean>;
  /** When the last of those who asked it came. */
  since: number;
  step: number;
  /** Resolves when `done` has been taken note of. */
  heard: Promise<void>;
};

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
  readonly #refused = new Map<
    string,
    { asked: number; token: string | null }
  >();
  /**
   * By device and path: the token that was refused last, once the question of that request was answered. The token is
   * older than the question. So a position in it that is still missing is one that nobody has.
   */
  readonly #judged = new Map<string, string>();
  #since = -Infinity;
  #open: Question | null = null;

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
    this.#open = null;
    this.#judged.clear();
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
    const { done, isSoon } = run();
    const one = this.#open?.done === done
      ? this.#open
      : this.#open = this.#listen(done, link);
    // The link may have joined this question to the one before.
    Object.assign(one, { since, step });
    if (isSoon) await within(one.heard, this.#limit);
  }

  /** It counts also when it comes after the read has given up. */
  #listen(done: Promise<boolean>, link: number): Question {
    const heard = done.then((isDone) => {
      if (this.#open === one) this.#open = null;
      // Another link has taken over meanwhile. What the old one heard says nothing about its peer.
      if (isDone && this.#link === link) this.#hear(one);
    }, () => {});
    const one: Question = { done, heard, since: 0, step: 0 };
    return one;
  }

  #hear({ since, step }: Question): void {
    this.#since = Math.max(this.#since, since);
    this.#answered = Math.max(this.#answered, step);
    for (const [who, { asked, token }] of this.#refused) {
      if (asked >= step) continue;
      this.#refused.delete(who);
      if (token !== null) this.#judged.set(who, token);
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
    token: string | null = null,
  ): boolean {
    if (this.isSettled(asked) || !isBehind()) return false;
    const who = `${device} ${path}`;
    const before = this.#refused.get(who);
    this.#refused.set(who, {
      asked: Math.max(asked, before?.asked ?? 0),
      token,
    });
    return true;
  }

  /** This token was refused, and the peer was heard since. If it is still not covered, it never will be. */
  isJudged(device: Id, path: string, token: string): boolean {
    return this.#judged.get(`${device} ${path}`) === token;
  }

  /**
   * `isCovered`: has this node everything that the token names? Then it is no longer behind what this device had seen
   * when it was refused, also if the peer was not heard since.
   */
  wasRefused(
    device: Id,
    path: string,
    isCovered: (token: string) => boolean = () => false,
  ): boolean {
    const refusal = this.#refused.get(`${device} ${path}`);
    if (refusal === undefined || !this.#isPaired()) return false;
    return refusal.token === null || !isCovered(refusal.token);
  }
}
