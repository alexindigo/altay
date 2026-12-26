// The `Content` of the contract. Each call reads the text again and keeps nothing.
import type { Content } from '#altay/contract/content.ts';
import { calendarMatches } from './calendar-filter.ts';
import { cardMatches } from './contact-filter.ts';
import { expandCalendar } from './expand.ts';
import { inspectText } from './inspect.ts';
import { Budget, ContentError, Undecided } from './limits.ts';
import { Zones } from './timing.ts';
import { parseTree } from './tree.ts';
import { UTC, writtenZone, type Zone } from './zone.ts';

/** The zone for floating times. The text is a VTIMEZONE, alone or in a VCALENDAR. */
export function floatingZone(timezone: string | null, budget: Budget): Zone {
  if (timezone === null) return UTC;
  try {
    const root = parseTree(timezone);
    const found = root[0] === 'vtimezone'
      ? root
      : root[2].find(([name]) => name === 'vtimezone');
    return found ? writtenZone(found, budget) : UTC;
  } catch (error) {
    if (error instanceof ContentError) return UTC;
    throw error;
  }
}

/** `fallback` for text that is not readable. `inspect` keeps such text out of the store. */
function whenReadable<T>(fallback: T, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof ContentError) return fallback;
    throw error;
  }
}

export const content: Content = {
  inspect: inspectText,

  matchesCalendar: (body, filter, timezone) =>
    whenReadable(false, () => {
      const budget = new Budget();
      const calendar = parseTree(body);
      try {
        const zones = new Zones(
          calendar,
          floatingZone(timezone, budget),
          budget,
        );
        return calendarMatches(filter, calendar, { zones, budget });
      } catch (error) {
        // An app can handle an item too many, but not one that is missing.
        if (error instanceof Undecided) return true;
        throw error;
      }
    }),

  matchesContact: (body, filter) =>
    whenReadable(false, () => cardMatches(filter, parseTree(body))),

  expand: (body, range) =>
    whenReadable(body, () => {
      const budget = new Budget();
      const calendar = parseTree(body);
      const zones = new Zones(calendar, UTC, budget);
      return expandCalendar(calendar, range, zones, budget);
    }),
};
