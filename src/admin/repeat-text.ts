// A repeat rule in words, such as `Every 2 weeks on Monday and Friday, until 2027-01-04`.
import type { Property } from '#altay/content/lines.ts';

const UNITS: Record<string, string> = {
  SECONDLY: 'second',
  MINUTELY: 'minute',
  HOURLY: 'hour',
  DAILY: 'day',
  WEEKLY: 'week',
  MONTHLY: 'month',
  YEARLY: 'year',
};

const DAYS: Record<string, string> = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday',
};

const PLACES: Record<string, string> = {
  '1': 'the first ',
  '2': 'the second ',
  '3': 'the third ',
  '4': 'the fourth ',
  '5': 'the fifth ',
  '-1': 'the last ',
};

/** What has no words here is added as it is written, so that two different rules never look the same. */
export function ruleText({ value }: Pick<Property, 'value'>): string {
  const parts = new Map<string, string>();
  for (const part of value.toUpperCase().split(';')) {
    const equals = part.indexOf('=');
    if (equals > 0) {
      parts.set(part.slice(0, equals).trim(), part.slice(equals + 1).trim());
    }
  }
  const take = (name: string) => {
    const found = parts.get(name);
    parts.delete(name);
    return found;
  };
  const unit = UNITS[take('FREQ') ?? ''];
  if (unit === undefined) return value;
  const interval = Number(take('INTERVAL') ?? 1);
  const texts = [
    interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`,
  ];
  const days = parts.get('BYDAY')?.split(',').map(dayText);
  if (days !== undefined && !days.includes(null)) {
    parts.delete('BYDAY');
    texts.push(`on ${listText(days as string[])}`);
  }
  const monthDays = parts.get('BYMONTHDAY')?.split(',');
  if (monthDays?.every((day) => /^\d+$/.test(day))) {
    parts.delete('BYMONTHDAY');
    texts.push(`on day ${listText(monthDays)}`);
  }
  const times = take('COUNT');
  const until = untilText(parts.get('UNTIL') ?? '');
  if (until !== null) parts.delete('UNTIL');
  if (!isWeekStartNeeded(unit, interval, parts, days !== undefined)) {
    parts.delete('WKST');
  }
  const text = texts.join(' ') + (times ? `, ${times} times` : '') +
    (until ? `, until ${until}` : '');
  const rest = [...parts].map(([name, value]) => `${name}=${value}`);
  return rest.length === 0 ? text : `${text} (${rest.join(', ')})`;
}

function untilText(value: string): string | null {
  const found = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/.exec(value);
  if (found === null) return null;
  const [, year, month, day, hour, minute, second, utc] = found;
  const date = `${year}-${month}-${day}`;
  if (hour === undefined) return date;
  const time = [hour, minute, ...(second === '00' ? [] : [second])].join(':');
  return `${date} ${time}${utc ? ' UTC' : ''}`;
}

/** Monday is the usual one. Another one changes the dates only here (RFC 5545, section 3.3.10). */
function isWeekStartNeeded(
  unit: string,
  interval: number,
  parts: ReadonlyMap<string, string>,
  hasDays: boolean,
): boolean {
  return parts.get('WKST') !== 'MO' &&
    (unit === 'week' && interval > 1 && hasDays || parts.has('BYWEEKNO'));
}

function dayText(day: string): string | null {
  const [, place, name] = /^\+?(-?\d+)?([A-Z]{2})$/.exec(day) ?? [];
  const known = DAYS[name];
  if (known === undefined) return null;
  if (place === undefined) return known;
  return PLACES[place] === undefined ? null : PLACES[place] + known;
}

function listText(all: readonly string[]): string {
  return all.length < 2
    ? all.join('')
    : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}
