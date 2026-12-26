// Dates, times and durations as they are written, RFC 5545, sections 3.3.4 to 3.3.6.
import {
  civil,
  DAY,
  dayNumber,
  daysInMonth,
  HOUR,
  MAX_YEAR,
  MINUTE,
  modulo,
  SECOND,
} from './dates.ts';
import { ContentError } from './limits.ts';

/** `isDate`: a date without time. `isUtc`: written with a Z. */
export type Written = { wall: number; isDate: boolean; isUtc: boolean };

/** Days follow the clock on the wall, the rest is exact time. Both have the same sign. */
export type Duration = { days: number; time: number };

/** Reads the forms of iCalendar and of jCal. A time that is missing makes it a date. */
export function readWritten(value: unknown): Written {
  const match =
    /^(\d{4})-?(\d\d)-?(\d\d)(?:T(?:(\d\d):?(\d\d):?(\d\d)|::)(Z?))?$/
      .exec(String(value));
  if (!match) throw new ContentError('a date is not readable');
  const [year, month, day] = match.slice(1, 4).map(Number);
  const isDate = match[4] === undefined;
  const [hour, minute, second] = isDate
    ? [0, 0, 0]
    : match.slice(4, 7).map(Number);
  const isValid = month >= 1 && month <= 12 && day >= 1 &&
    day <= daysInMonth(year, month) && hour < 24 && minute < 60 && second <= 60;
  if (!isValid) throw new ContentError('a date does not exist');
  return {
    wall: dayNumber(year, month, day) * DAY + hour * HOUR + minute * MINUTE +
      // A leap second counts as second 59.
      Math.min(second, 59) * SECOND,
    isDate,
    isUtc: match[7] === 'Z',
  };
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** The iCalendar form. */
export function writeWritten({ wall, isDate, isUtc }: Written): string {
  const { year, month, day } = civil(Math.floor(wall / DAY));
  const date = `${pad(year, 4)}${pad(month)}${pad(day)}`;
  if (isDate) return date;
  const time = modulo(wall, DAY);
  const clock = [
    Math.floor(time / HOUR),
    Math.floor(time / MINUTE) % 60,
    Math.floor(time / SECOND) % 60,
  ];
  return `${date}T${clock.map((part) => pad(part)).join('')}${
    isUtc ? 'Z' : ''
  }`;
}

/** Longer than all the years that a date can have. Time zones cannot count further. */
const LONGEST = MAX_YEAR * 366 * DAY;

/** `null` if it is not a duration, or an endless one. */
export function readDuration(value: unknown): Duration | null {
  const match =
    /^([+-]?)P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/
      .exec(String(value));
  if (!match || !/\d/.test(match[0])) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const [weeks, days, hours, minutes, seconds] = match.slice(2)
    .map((part) => Number(part ?? 0));
  const duration = {
    days: sign * (weeks * 7 + days),
    time: sign * (hours * HOUR + minutes * MINUTE + seconds * SECOND),
  };
  return Math.abs(roughLength(duration)) > LONGEST ? null : duration;
}

/** About how long a duration is. A day can be an hour shorter or longer. */
export function roughLength(duration: Duration): number {
  return duration.days * DAY + duration.time;
}

/** Reads `+01:00` or `-05:00:00`, as ical.js writes `TZOFFSETTO`. */
export function readOffset(value: unknown): number {
  const match = /^([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(String(value));
  if (!match) throw new ContentError('an offset is not readable');
  const size = Number(match[2]) * HOUR + Number(match[3]) * MINUTE +
    Number(match[4] ?? 0) * SECOND;
  if (size >= DAY) throw new ContentError('an offset is too large');
  return match[1] === '-' ? -size : size;
}
