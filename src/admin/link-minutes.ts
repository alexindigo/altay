// The last 30 minutes of the link, one mark for each. Nothing that Home has not seen counts as healthy.
import type { Minute, Timestamp } from './types.ts';

export type LinkChange = { at: Timestamp; state: 'up' | 'down' };

const MINUTE = 60_000;
const MINUTES = 30;

/** Remembers as much as the pages show. Begins empty with the program and with each pairing. */
export class LinkHistory {
  readonly #changes: LinkChange[] = [];

  get changes(): readonly LinkChange[] {
    return this.#changes;
  }

  note(state: LinkChange['state'], at: Timestamp): void {
    const list = this.#changes;
    if (list.at(-1)?.state !== state) list.push({ at, state });
    // The last change before the first minute says how that minute began.
    while (list.length > 1 && list[1].at <= at - (MINUTES + 1) * MINUTE) {
      list.shift();
    }
  }
}

/** The last one is the present minute. */
export function minutesOf(
  changes: readonly LinkChange[],
  now: Timestamp,
): Minute[] {
  const present = Math.floor(now / MINUTE) * MINUTE;
  return Array.from({ length: MINUTES }, (_, i) => {
    const from = present - (MINUTES - 1 - i) * MINUTE;
    return minuteOf(changes, from, Math.min(from + MINUTE, now + 1));
  });
}

function minuteOf(
  changes: readonly LinkChange[],
  from: Timestamp,
  to: Timestamp,
): Minute {
  const before = changes.findLast(({ at }) => at <= from)?.state ?? 'unknown';
  const during = changes.filter(({ at }) => at > from && at < to)
    .map(({ state }) => state);
  const states = [before, ...during];
  if (states.includes('down')) return 'down';
  return states.includes('unknown') ? 'unknown' : 'up';
}
