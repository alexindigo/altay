// Time zones: from the VTIMEZONE in the text, or by name from the system.
import { DAY } from './dates.ts';
import { type Budget, ContentError } from './limits.ts';
import { readRule, type Rule } from './rule.ts';
import { ruleStarts } from './rule-dates.ts';
import type { Component } from './lines.ts';
import { propertiesOf, propertyOf, valuesOf } from './tree.ts';
import {
  type Duration,
  readOffset,
  readWritten,
  type Written,
} from './values.ts';

export interface Zone {
  /** The first moment with this wall time. One that is skipped counts with the offset before the gap. */
  toUtc(wall: number): number;
  toWall(utc: number): number;
  /** The next moment, up to `until`, from which another offset can count. */
  nextChange(utc: number, until: number): number | null;
}

export const UTC: Zone = {
  toUtc: (wall) => wall,
  toWall: (utc) => utc,
  nextChange: () => null,
};

/** A STANDARD or DAYLIGHT part. */
type Observance = {
  start: number;
  before: number;
  after: number;
  rules: Rule[];
  dates: Written[];
};

/** From `utc` on, clocks are `after` ahead of UTC. */
type Change = { utc: number; before: number; after: number };

function readObservance(component: Component): Observance {
  const value = (name: string) => {
    const property = propertyOf(component, name);
    if (!property) throw new ContentError('a time zone is incomplete');
    return valuesOf(property)[0];
  };
  return {
    start: readWritten(value('dtstart')).wall,
    before: readOffset(value('tzoffsetfrom')),
    after: readOffset(value('tzoffsetto')),
    rules: propertiesOf(component, 'rrule').map((rule) =>
      readRule(valuesOf(rule)[0])
    ),
    dates: propertiesOf(component, 'rdate')
      .flatMap((property) => valuesOf(property).map(readWritten)),
  };
}

/** All changes to one observance up to a wall time. */
function* changesOf(
  observance: Observance,
  horizon: number,
  budget: Budget,
): Generator<Change> {
  const { start, before, after, rules, dates } = observance;
  const window = { from: -Infinity, to: horizon };
  yield { utc: start - before, before, after };
  for (const rule of rules) {
    for (const wall of ruleStarts(rule, start, false, window, budget)) {
      const reached = rule.until?.isUtc ? wall - before : wall;
      if (rule.until && reached > rule.until.last) break;
      yield { utc: wall - before, before, after };
    }
  }
  for (const date of dates) {
    budget.spend();
    const wall = date.isDate
      ? date.wall + start - Math.floor(start / DAY) * DAY
      : date.wall;
    yield { utc: date.isUtc ? wall : wall - before, before, after };
  }
}

/** The last change at or before a moment, or -1. */
function lastChange(changes: Change[], utc: number): number {
  let low = 0;
  let high = changes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (changes[middle].utc <= utc) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

class WrittenZone implements Zone {
  #observances: Observance[];
  #budget: Budget;
  #changes: Change[] = [];
  #horizon = -Infinity;

  constructor(component: Component, budget: Budget) {
    this.#observances = component.components
      .filter(({ name }) => name === 'standard' || name === 'daylight')
      .map(readObservance);
    if (this.#observances.length === 0) {
      throw new ContentError('a time zone is empty');
    }
    this.#budget = budget;
  }

  toUtc(wall: number): number {
    const changes = this.#changesUntil(wall);
    // Offsets are less than a day, so only changes within a day of the wall time matter.
    const first = lastChange(changes, wall - DAY);
    let index = first;
    for (; index < changes.length; index++) {
      const from = index < 0 ? -Infinity : changes[index].utc;
      if (from > wall + DAY) break;
      const to = changes[index + 1]?.utc ?? Infinity;
      const utc = wall - this.#offset(index);
      if (utc < from) break;
      if (utc < to) return utc;
    }
    return wall - this.#offset(Math.max(index - 1, first));
  }

  toWall(utc: number): number {
    return utc + this.#offset(lastChange(this.#changesUntil(utc), utc));
  }

  nextChange(utc: number, until: number): number | null {
    const changes = this.#changesUntil(until);
    const next = changes[lastChange(changes, utc) + 1]?.utc ?? Infinity;
    return next <= until ? next : null;
  }

  /** The offset after a change. Before the first change, the one it replaces. */
  #offset(index: number): number {
    return index < 0 ? this.#changes[0].before : this.#changes[index].after;
  }

  #changesUntil(time: number): Change[] {
    if (time + 2 * DAY <= this.#horizon) return this.#changes;
    this.#horizon = time + 10 * 366 * DAY;
    this.#changes = this.#observances
      .flatMap((part) => [...changesOf(part, this.#horizon, this.#budget)])
      .sort((a, b) => a.utc - b.utc);
    return this.#changes;
  }
}

/** Reads a VTIMEZONE. Throws `ContentError` if it cannot be used. */
export function writtenZone(component: Component, budget: Budget): Zone {
  return new WrittenZone(component, budget);
}

/** A zone of the system by its IANA name, for text that names a zone without describing it. */
export function namedZone(name: string): Zone | null {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
  } catch {
    return null;
  }
  return {
    // "compatible" is the rule of RFC 5545 for times that come twice or never.
    toUtc: (wall) =>
      Temporal.Instant.fromEpochMilliseconds(wall).toZonedDateTimeISO('UTC')
        .toPlainDateTime()
        .toZonedDateTime(name, { disambiguation: 'compatible' })
        .epochMilliseconds,
    toWall: (utc) =>
      utc + Temporal.Instant.fromEpochMilliseconds(utc)
          .toZonedDateTimeISO(name).offsetNanoseconds / 1e6,
    nextChange: (utc, until) => {
      const next = Temporal.Instant.fromEpochMilliseconds(utc)
        .toZonedDateTimeISO(name).getTimeZoneTransition('next');
      return next !== null && next.epochMilliseconds <= until
        ? next.epochMilliseconds
        : null;
    },
  };
}

/** Adds the days on the wall clock of the zone, then the exact time. */
export function addDuration(
  utc: number,
  duration: Duration,
  zone: Zone,
): number {
  const moved = duration.days === 0
    ? utc
    : zone.toUtc(zone.toWall(utc) + duration.days * DAY);
  return moved + duration.time;
}
