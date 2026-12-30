// Dates, times and names as people read them. English words, and the clock (12 or 24 hours) that the browser uses.
import type {
  Contents,
  DeviceKind,
  LocalDate,
  LocalTime,
  Timestamp,
} from '../../../src/admin/types.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export type Formats = ReturnType<typeof createFormats>;

/** `zone` is only for tests: the browser's own is the default. */
export function createFormats(hour12: boolean, zone?: string) {
  const format = (options: Intl.DateTimeFormatOptions, timeZone = zone) => {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      ...options,
    });
    // The space before AM is a special one in newer browsers.
    return (at: Timestamp | Date) =>
      formatter.format(at).replace(/\u202f/g, ' ');
  };
  const clock: Intl.DateTimeFormatOptions = hour12
    ? { hour: 'numeric', minute: '2-digit', hour12: true }
    : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const time = format(clock);
  const wallTime = format(clock, 'UTC');
  const dayKey = format({ year: 'numeric', month: '2-digit', day: '2-digit' });
  const shortDay = format({ month: 'short', day: 'numeric' });
  const longDay = format({ month: 'short', day: 'numeric', year: 'numeric' });
  const fullDay = format({ month: 'long', day: 'numeric', year: 'numeric' });
  const heading = format({ weekday: 'long', month: 'short', day: 'numeric' });
  const wallShort = format({ month: 'short', day: 'numeric' }, 'UTC');
  const wallYear = format(
    { month: 'short', day: 'numeric', year: 'numeric' },
    'UTC',
  );
  const wallLong = format({
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }, 'UTC');

  /** Days of the calendar, because a day can have 23 or 25 hours. */
  const dayNumber = (at: Timestamp) => Date.parse(`${dayKey(at)} UTC`) / DAY;

  function day(at: Timestamp, now: Timestamp): string {
    const ago = dayNumber(now) - dayNumber(at);
    if (ago === 0) return 'Today';
    if (ago === 1) return 'Yesterday';
    return Math.abs(now - at) < 300 * DAY ? shortDay(at) : longDay(at);
  }

  /** `9:58 AM` today, otherwise with the day. */
  function moment(at: Timestamp, now: Timestamp): string {
    const on = day(at, now);
    return on === 'Today' ? time(at) : stamp(at, now);
  }

  /** With the day, also for today: `Today, 9:58 AM` */
  const stamp = (at: Timestamp, now: Timestamp) =>
    `${day(at, now)}, ${time(at)}`;

  /** In a sentence: `today at 9:58 AM`, `on Dec 24 at 9:03 AM` */
  function past(at: Timestamp, now: Timestamp): string {
    const on = day(at, now);
    const near = on === 'Today' || on === 'Yesterday';
    return `${near ? on.toLowerCase() : `on ${on}`} at ${time(at)}`;
  }

  const wall = (at: LocalTime) =>
    new Date(`${at.date}T${at.time ?? '00:00'}:00Z`);

  return {
    time,
    day,
    moment,
    stamp,
    past,
    /** `Dec 27, 2026` */
    date: longDay,
    /** `June 24, 2027` */
    fullDate: fullDay,
    /** `Saturday, Dec 26 / 10:42 AM` */
    heading: (at: Timestamp) => `${heading(at)} / ${time(at)}`,
    /** The time that is written in an event, with nothing converted. */
    eventTime: (
      at: LocalTime,
    ) => (at.time === null ? null : wallTime(wall(at))),
    eventDay: (date: LocalDate, withYear = false) =>
      (withYear ? wallYear : wallShort)(new Date(`${date}T00:00:00Z`)),
    eventDate: (date: LocalDate) => wallLong(new Date(`${date}T00:00:00Z`)),
  };
}

export function browserFormats(): Formats {
  const { hour12 } = new Intl.DateTimeFormat(undefined, { hour: 'numeric' })
    .resolvedOptions();
  return createFormats(hour12 ?? true);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** `2 minutes`, for how long something is, not for a moment. */
export function duration(milliseconds: number): string {
  const minutes = Math.round(Math.abs(milliseconds) / MINUTE);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return plural(minutes, 'minute');
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return [
    days && plural(days, 'day'),
    hours && plural(hours, 'hour'),
    minutes % 60 && plural(minutes % 60, 'minute'),
  ].filter(Boolean).join(' ');
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return picked.map((word) => [...word][0] ?? '').join('').toUpperCase();
}

/** `a`, `a and b`, `a, b and c` */
export function listOf(names: string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export const deviceApp: Record<DeviceKind, string> = {
  iphone: 'Apple Calendar',
  mac: 'Apple Calendar',
  davx5: 'DAVx5',
  thunderbird: 'Thunderbird',
};

export function capital(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function isBook(contents: Contents[]): boolean {
  return contents.includes('contacts');
}

/** `Events`, `Events, tasks and notes`, or `Address book` */
export function contentsName(contents: Contents[]): string {
  return isBook(contents) ? 'Address book' : capital(listOf(contents));
}

/** Only a calendar for nothing but tasks looks like a list. */
export function contentsIcon(
  contents: Contents[],
): 'book' | 'tasks' | 'calendars' {
  if (isBook(contents)) return 'book';
  return contents.every((one) => one === 'tasks') ? 'tasks' : 'calendars';
}

/** `calendar` or `address book` */
export function collectionNoun(contents: Contents[]): string {
  return isBook(contents) ? 'address book' : 'calendar';
}

/** `F7KR 3HWM ...` as two lines of four groups. Anything else is one line, and breaks where it has to. */
export function passwordLines(password: string): string[] {
  const groups = password.split(' ');
  if (groups.length < 8) return [password];
  return [groups.slice(0, 4).join(' '), groups.slice(4).join(' ')];
}
