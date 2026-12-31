// When a link that fails is worth a word. Home checks in from time to time, so one try that fails is nothing that anybody
// has to know: the next one comes soon, and until then everybody has what they had.
import type { LinkProblem } from '#altay/link/failure.ts';
import type { LinkStatus } from '#altay/link/home.ts';

/** Then at least one of the usual visits is missing too. */
const LONG_MS = 10 * 60_000;
/** Something new at Home is normally at the Facade within a second or two. */
const WAITING_MS = 60_000;

/** Does somebody wait to hear how the link is? Then one visit that fails is worth a word too. */
export class Asked {
  #isOpen: boolean;
  /** Those whose visit has not ended. */
  #waiting = 0;

  constructor(isOpen = false) {
    this.#isOpen = isOpen;
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }

  /** `ask` resolves when the visit is over that began after it. A good one is the answer, otherwise the next good one. */
  async until(ask: () => Promise<void>, isGood: () => boolean): Promise<void> {
    this.#isOpen = true;
    this.#waiting++;
    await ask();
    this.#waiting--;
    if (isGood()) this.noteGood();
  }

  /** A visit has done everything. It may be one from before the question. */
  noteGood(): void {
    if (this.#waiting === 0) this.#isOpen = false;
  }
}

/** Since when people should know that the public server cannot be reached. `null`: all is well, or it is too early to say. */
export function downSince(
  { cause, since, stopped, waitingSince }: Pick<
    LinkStatus,
    'cause' | 'since' | 'stopped' | 'waitingSince'
  >,
  now: number,
  /** Somebody asked for this visit, and wants to know what came of it. */
  isAsked = false,
): number | null {
  if (cause === null) return null;
  const isLong = now - since >= LONG_MS;
  const isWaiting = waitingSince !== null && now - waitingSince > WAITING_MS;
  return stopped || isAsked || isLong || isWaiting ? since : null;
}

/** With these the Facade was there and has answered, and still nothing crosses. */
const ANSWERED: ReadonlySet<LinkProblem> = new Set<LinkProblem>([
  'facade-full',
  'home-full',
  'version',
  'refused',
  'failed',
  'unrecoverable',
  'false-marks',
  'unexpected-rollback',
]);

/** Nobody was there at the last try. Another server, or no address to go to, are problems of their own. */
export function isUnanswered(
  { cause, problem }: Pick<LinkStatus, 'cause' | 'problem'>,
): boolean {
  return cause?.call === 'connect' &&
    (problem === null || ANSWERED.has(problem));
}

export function standsStill(
  { cause, problem }: Pick<LinkStatus, 'cause' | 'problem'>,
): boolean {
  return problem !== null && ANSWERED.has(problem) && cause !== null &&
    cause.call !== 'connect';
}

/**
 * When the link began to stand still, and when that was over. `since` of the status cannot say it: that is when the last
 * good visit ended, also if nobody was there at first and something else is wrong now.
 */
export class Standstill {
  #began: number | null = null;
  #ended = 0;

  /** With every change of the status. */
  note(isStanding: boolean, now: number): void {
    if (isStanding) this.#began ??= now;
    else if (this.#began !== null) {
      this.#began = null;
      this.#ended = now;
    }
  }

  /** When the present state began. */
  from(since: number): number {
    return Math.max(since, this.#began ?? this.#ended);
  }
}
