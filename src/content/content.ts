// The `Content` of the contract. Each call reads the text again and keeps nothing.
import type { Content } from '#altay/contract/content.ts';
import { calendarMatches } from './calendar-filter.ts';
import { cardMatches } from './contact-filter.ts';
import { expandCalendar } from './expand.ts';
import { inspectText } from './inspect.ts';
import { Budget, ContentError, Undecided } from './limits.ts';
import { parseTree } from './lines.ts';
import { Zones } from './timing.ts';
import { UTC, writtenZone, type Zone } from './zone.ts';

/** The zone for floating times. The text is a VTIMEZONE, alone or in a VCALENDAR. */
export function floatingZone(timezone: string | null, budget: Budget): Zone {
  if (timezone === null) return UTC;
  return whenReadable(UTC, () => {
    const root = parseTree(timezone);
    const found = [root, ...root.components]
      .find(({ name }) => name === 'vtimezone');
    return found ? writtenZone(found, budget) : UTC;
  });
}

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

  // What cannot be read matches: a missing item is worse than one too many.
  matchesCalendar: (body, filter, timezone) =>
    whenReadable(true, () => {
      const budget = new Budget();
      const calendar = parseTree(body);
      const zones = new Zones(calendar, floatingZone(timezone, budget), budget);
      return calendarMatches(filter, calendar, { zones, budget });
    }),

  matchesContact: (body, filter) =>
    whenReadable(true, () => cardMatches(filter, parseTree(body))),

  // What cannot be read stays as it is.
  expand: (body, range) =>
    whenReadable<string | null>(body, () => {
      const budget = new Budget();
      const calendar = parseTree(body);
      const zones = new Zones(calendar, UTC, budget);
      try {
        return expandCalendar(calendar, range, zones, budget);
      } catch (error) {
        if (error instanceof Undecided) return null;
        throw error;
      }
    }),
};
