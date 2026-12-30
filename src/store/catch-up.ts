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

/** Why a listing of this device has to wait. */
type Refusal = {
  /** When the last of these requests had asked. */
  asked: number;
  /** Those that named something which is not here. */
  tokens: Set<string>;
  /** Only the peer can say that nothing is missing, because it is not known what. */
  needsPeer: boolean;
};

/** An app has one token for each path. More than this only comes from one that makes them up. */
const MAX_TOKENS = 16;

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
  /** Which device got `behind` for which path. In memory only. */
  readonly #refused = new Map<string, Refusal>();
  /**
   * By device and path: the tokens that were refused, once the question of those requests was answered. They are older
   * than the question. So a position in one that is still missing is one that nobody has.
   */
  readonly #judged = new Map<string, ReadonlySet<string>>();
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
    for (const [who, { asked, tokens }] of this.#refused) {
      if (asked >= step) continue;
      this.#refused.delete(who);
      if (tokens.size > 0) this.#judged.set(who, tokens);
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
    let refusal = this.#refused.get(who);
    if (refusal === undefined) {
      refusal = { asked, tokens: new Set(), needsPeer: false };
      this.#refused.set(who, refusal);
    }
    refusal.asked = Math.max(asked, refusal.asked);
    if (token === null) refusal.needsPeer = true;
    else noteToken(refusal, token);
    return true;
  }

  /** This token was refused, and the peer was heard since. If it is still not covered, it never will be. */
  isJudged(device: Id, path: string, token: string): boolean {
    return this.#judged.get(`${device} ${path}`)?.has(token) ?? false;
  }

  /**
   * `isCovered`: has this node everything that the token names? When that is true of each one that was refused, it is no
   * longer behind what this device had seen, also if the peer was not heard since.
   */
  wasRefused(
    device: Id,
    path: string,
    isCovered: (token: string) => boolean = () => false,
  ): boolean {
    const refusal = this.#refused.get(`${device} ${path}`);
    if (refusal === undefined || !this.#isPaired()) return false;
    return refusal.needsPeer || ![...refusal.tokens].every(isCovered);
  }
}

function noteToken(refusal: Refusal, token: string): void {
  const { tokens } = refusal;
  tokens.add(token);
  if (tokens.size <= MAX_TOKENS) return;
  const [oldest] = tokens;
  tokens.delete(oldest);
  refusal.needsPeer = true;
}
