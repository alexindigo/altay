// The instances of one calendar item: repeat rules, extra and excluded dates, and changed instances.
import { DAY, dayOfWall } from './dates.ts';
import { type Budget, ContentError } from './limits.ts';
import { ruleStarts, type Window } from './rule-dates.ts';
import { type End, type Moment, type Timing, utcOf } from './timing.ts';
import { roughLength } from './values.ts';
import { addDuration } from './zone.ts';

export type Instance = {
  start: Moment;
  utc: number;
  /** `null` if nothing in the text gives an end. */
  end: number | null;
  /** The start before any change, which names the instance. */
  original: Moment;
};

/** Moments in UTC, open at the end. */
export type Range = { start: number; end: number };

/** Which starts can matter: `before` and `after` widen the range. */
export type Reach = { before: number; after: number };

/** The end of an instance that starts at `start`, if the component starts at `first`. */
function endOf(end: End | null, first: Moment, start: Moment): number | null {
  if (end === null) return null;
  if (end.kind === 'duration') {
    return addDuration(utcOf(start), end.duration, start.zone);
  }
  if (end.moment.isDate && first.isDate) {
    return start.zone.toUtc(start.wall + end.moment.wall - first.wall);
  }
  // The same exact duration for every instance: RFC 5545, section 3.8.5.3.
  return utcOf(start) + utcOf(end.moment) - utcOf(first);
}

/** At least how long an instance can be. */
function longest(timing: Timing): number {
  const length = (end: End | null, start: Moment) =>
    end === null
      ? DAY
      : end.kind === 'duration'
      ? Math.abs(roughLength(end.duration))
      : Math.abs(end.moment.wall - start.wall);
  if (!timing.start) return 0;
  return timing.dates.reduce(
    (most, date) => Math.max(most, length(date.end, date.moment)),
    length(timing.end, timing.start),
  );
}

function isInWindow({ wall }: Moment, { from, to }: Window): boolean {
  return wall >= from && wall <= to;
}

/** How far a component with THISANDFUTURE moves the wall time of the instances. */
function shiftOf({ start, replaces }: Timing): number {
  if (!start || !replaces) return 0;
  return start.wall - start.zone.toWall(utcOf(replaces));
}

/** Instances that are left out or replaced. A date without time stands for the whole day. */
class Exceptions {
  #moments = new Set<number>();
  #days = new Set<number>();
  #dayOfMoments = new Set<number>();

  constructor(moments: Moment[]) {
    for (const moment of moments) {
      if (moment.isDate) this.#days.add(dayOfWall(moment.wall));
      else {
        this.#moments.add(utcOf(moment));
        this.#dayOfMoments.add(dayOfWall(moment.wall));
      }
    }
  }

  has(moment: Moment, utc: number): boolean {
    const day = dayOfWall(moment.wall);
    if (this.#days.has(day)) return true;
    return moment.isDate ? this.#dayOfMoments.has(day) : this.#moments.has(utc);
  }
}

/** All components of one item: those with the rules, and those that replace instances. */
export class Schedule {
  readonly timings: Timing[];
  #masters: { timing: Timing; excluded: Exceptions }[];
  #replaced: Exceptions;
  /** Components with THISANDFUTURE, by the instance they start at. */
  #later: { from: number; timing: Timing }[];
  #longestShift: number;
  #budget: Budget;

  constructor(timings: Timing[], budget: Budget) {
    this.timings = timings;
    this.#budget = budget;
    const replacing = timings.flatMap(({ replaces }) => replaces ?? []);
    this.#replaced = new Exceptions(replacing);
    this.#masters = timings.filter(({ replaces }) => replaces === null)
      .map((timing) => ({ timing, excluded: new Exceptions(timing.excluded) }));
    this.#later = timings.flatMap((timing) =>
      timing.andLater && timing.replaces && timing.start
        ? [{ from: utcOf(timing.replaces), timing }]
        : []
    ).sort((a, b) => a.from - b.from);
    this.#longestShift = this.#later.reduce(
      (most, { timing }) => Math.max(most, Math.abs(shiftOf(timing))),
      0,
    );
  }

  /**
   * The instances that have their content from this component and can matter for the range. Some others
   * may be among them, and one that is given twice comes twice. Throws `Undecided`.
   */
  *instancesOf(
    source: Timing,
    range: Range,
    reach: Reach,
  ): Generator<Instance> {
    // Offsets from UTC are less than a day, so far instances need no look at their time zone.
    const margin = longest(source) + this.#longestShift + 2 * DAY;
    const window = {
      from: range.start - reach.before - margin,
      to: range.end + reach.after + margin,
    };
    if (source.replaces) {
      const { start, end, replaces } = source;
      if (start && isInWindow(start, window)) {
        yield this.#instance(source, start, end, replaces);
      }
      if (!source.andLater) return;
    }
    for (const { timing, excluded } of this.#masters) {
      if (!source.replaces && timing !== source) continue;
      for (const { moment, end } of this.#starts(timing, window)) {
        if (!isInWindow(moment, window)) continue;
        const utc = utcOf(moment);
        if (excluded.has(moment, utc)) continue;
        if (this.#replaced.has(moment, utc)) continue;
        const later = this.#laterFor(utc);
        if (later !== (source.replaces ? source : null)) continue;
        yield later
          ? this.#moved(later, moment)
          : this.#instance(timing, moment, end ?? timing.end, moment);
      }
    }
  }

  #instance(
    timing: Timing,
    start: Moment,
    end: End | null,
    original: Moment,
  ): Instance {
    // The end of an RDATE period belongs to that date, not to the first instance.
    const first = end === timing.end ? timing.start ?? start : start;
    return {
      start,
      utc: utcOf(start),
      end: endOf(end, first, start),
      original,
    };
  }

  #moved(later: Timing, original: Moment): Instance {
    const { start, end } = later;
    if (!start) throw new ContentError('an exception has no start');
    const wall = start.zone.toWall(utcOf(original)) + shiftOf(later);
    return this.#instance(later, { ...start, wall }, end, original);
  }

  /** The last component with THISANDFUTURE at or before an instance. */
  #laterFor(utc: number): Timing | null {
    let found = null;
    for (const { from, timing } of this.#later) {
      this.#budget.spend();
      if (from > utc) break;
      found = timing;
    }
    return found;
  }

  *#starts(
    timing: Timing,
    window: Window,
  ): Generator<{ moment: Moment; end: End | null }> {
    const { start, rules, dates } = timing;
    if (!start) return;
    yield { moment: start, end: null };
    for (const date of dates) {
      this.#budget.spend();
      yield date;
    }
    for (const rule of rules) {
      const last = rule.until?.last ?? Infinity;
      const to = Math.min(window.to, last + 2 * DAY);
      const walls = ruleStarts(
        rule,
        start.wall,
        start.isDate,
        { from: window.from, to },
        this.#budget,
      );
      for (const wall of walls) {
        const moment = { ...start, wall };
        const isLocal = start.isDate || !rule.until?.isUtc;
        if ((isLocal ? wall : utcOf(moment)) > last) break;
        yield { moment, end: null };
      }
    }
  }
}
