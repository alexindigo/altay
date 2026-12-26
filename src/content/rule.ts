// Repeat rules, RFC 5545, section 3.3.10, as ical.js has read them.
import { DAY } from './dates.ts';
import { ContentError } from './limits.ts';
import { readWritten } from './values.ts';

const FREQUENCIES = [
  'YEARLY',
  'MONTHLY',
  'WEEKLY',
  'DAILY',
  'HOURLY',
  'MINUTELY',
  'SECONDLY',
] as const;
type Frequency = typeof FREQUENCIES[number];

/** `ordinal` 0 is every such day. `weekday` 0 is Sunday. */
type RuleDay = { ordinal: number; weekday: number };

export type Rule = {
  frequency: Frequency;
  interval: number;
  count: number | null;
  /** The last wall time or, if it has a Z, the last moment in UTC. */
  until: { last: number; isUtc: boolean } | null;
  /** 0 is Sunday. */
  weekStart: number;
  months: number[];
  weeks: number[];
  yearDays: number[];
  monthDays: number[];
  days: RuleDay[];
  hours: number[];
  minutes: number[];
  seconds: number[];
  positions: number[];
};

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function numbers(value: unknown): number[] {
  const list = value === undefined ? [] : [value].flat();
  return [...new Set(list.map(Number))].sort((a, b) => a - b);
}

function ruleDay(text: string): RuleDay {
  return {
    ordinal: Number(text.slice(0, -2)),
    weekday: WEEKDAYS.indexOf(text.slice(-2)),
  };
}

/** A date without time includes the whole day. */
function readUntil(value: unknown): Rule['until'] {
  const { wall, isDate, isUtc } = readWritten(value);
  return { last: isDate ? wall + DAY - 1 : wall, isUtc };
}

/** Takes the rule as ical.js has parsed it, which has checked the range of each number. */
export function readRule(value: unknown): Rule {
  const data = value as Record<string, unknown>;
  const frequency = FREQUENCIES.find((name) => name === data.freq);
  if (!frequency) throw new ContentError('a repeat rule has no frequency');
  const isGregorian =
    String(data.rscale ?? 'GREGORIAN').toUpperCase() === 'GREGORIAN';
  const isOmitting = String(data.skip ?? 'OMIT').toUpperCase() === 'OMIT';
  if (!isGregorian || !isOmitting) {
    // RFC 7529: another calendar, or moved instead of skipped dates.
    throw new ContentError('unsupported calendar system');
  }
  const days = data.byday === undefined ? [] : [data.byday].flat();
  return {
    frequency,
    interval: Number(data.interval ?? 1),
    count: data.count === undefined ? null : Number(data.count),
    until: data.until === undefined ? null : readUntil(data.until),
    weekStart: Number(data.wkst ?? 2) - 1,
    months: numbers(data.bymonth),
    weeks: numbers(data.byweekno),
    yearDays: numbers(data.byyearday),
    monthDays: numbers(data.bymonthday),
    days: days.map((day) => ruleDay(String(day))),
    hours: numbers(data.byhour),
    minutes: numbers(data.byminute),
    // Without leap seconds, second 60 counts as 59 (section 3.3.5).
    seconds: numbers(
      numbers(data.bysecond).map((second) => Math.min(second, 59)),
    ),
    positions: numbers(data.bysetpos).filter((position) => position !== 0),
  };
}
