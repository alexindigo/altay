// When a link that fails is worth a word. Home checks in from time to time, so one try that fails is nothing that anybody
// has to know: the next one comes soon, and until then everybody has what they had.
import type { LinkStatus } from '#altay/link/home.ts';

/** Then at least one of the usual visits is missing too. */
const LONG_MS = 10 * 60_000;
/** Something new at Home is normally at the Facade within a second or two. */
const WAITING_MS = 60_000;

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
