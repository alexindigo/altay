// When to ask the authority again. Pure functions.
import type { AcmeProblem } from './wire.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The longest window of the limits that Let's Encrypt has. */
export const LONGEST_WAIT = 7 * DAY;

/** The time that a `Retry-After` header names, in seconds or as a date. */
export function retryAt(
  value: string | undefined,
  now: number,
): number | undefined {
  if (!value) return undefined;
  const at = /^[0-9]{1,10}$/.test(value)
    ? now + Number(value) * 1000
    : /^[A-Z][a-z]{2}, [0-9]{2} [A-Z][a-z]{2} [0-9]{4} [0-9:]{8} GMT$/
        .test(value)
    ? Date.parse(value)
    : NaN;
  return at >= now ? Math.min(at, now + LONGEST_WAIT) : undefined;
}

/** 1, 10 and 100 minutes, then a day: below the limit of 5 failed checks per hour and name. */
export const failureDelay = (failures: number) =>
  [MINUTE, 10 * MINUTE, 100 * MINUTE][failures - 1] ?? DAY;

/**
 * How long to answer the authority's question. `expires` is when it stops asking, if it says so. A time
 * that is already over comes from a clock that is wrong, because the authority still asks.
 */
export function answerUntil(expires: unknown, now: number): number {
  const at = typeof expires === 'string' ? Date.parse(expires) : NaN;
  const most = now + LONGEST_WAIT;
  return at > now ? Math.min(at, most) : most;
}

// Trying again soon cannot help: somebody has to change something first.
const lasting = new Set([
  'badCSR',
  'caa',
  'invalidChain',
  'rejectedIdentifier',
  'unsupportedIdentifier',
  'userActionRequired',
]);

export type Pause = {
  /** The next attempt for this certificate. */
  retryAt: number;
  /** Until then the authority wants no request at all, also none for another certificate. */
  waitUntil: number | null;
};

/** `failures` counts this one too. */
export function pauseAfter(
  problem: Pick<AcmeProblem, 'code' | 'status' | 'retry'>,
  failures: number,
  now: number,
): Pause {
  const asked = retryAt(problem.retry, now);
  const limited = problem.code === 'rateLimited' || problem.status === 429;
  return {
    retryAt: now + (lasting.has(problem.code) ? DAY : failureDelay(failures)),
    waitUntil: asked ?? (limited ? now + HOUR : null),
  };
}

/** After two thirds of its time, or half for one that lives less than ten days. */
export function renewAt(from: number, to: number): number {
  const length = to - from;
  return Math.floor(to - length / (length < 10 * DAY ? 2 : 3));
}
