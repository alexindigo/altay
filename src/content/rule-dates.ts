// The dates of a repeat rule, RFC 5545, section 3.3.10.
//
// ical.js is not used for this: some valid rules never leave its `next()`, so a limit on steps is
// impossible, and it is wrong for `BYWEEKNO`, `20MO` and most uses of `BYSETPOS`.
import {
  type Civil,
  civil,
  DAY,
  dayNumber,
  dayOfWall,
  daysInMonth,
  daysInYear,
  HOUR,
  MAX_YEAR,
  MINUTE,
  modulo,
  SECOND,
  weekday,
  weekOf,
} from './dates.ts';
import { type Budget, Undecided } from './limits.ts';
import type { Rule } from './rule.ts';

/** Wall times. Dates outside may be left out. */
export type Window = { from: number; to: number };

/** The dates of one period of the rule, in order. */
type Candidates = { size: number; at(index: number): number };

type DayTest = (date: Civil, dayNo: number) => boolean;

/** Whether a list has `index`, counted from 1, or from the end with a negative number. */
function hasIndex(list: number[], index: number, length: number): boolean {
  return list.includes(index) || list.includes(index - length - 1);
}

function isRuleDay(rule: Rule, date: Civil, dayNo: number): boolean {
  const today = weekday(dayNo);
  const days = rule.days.filter((day) => day.weekday === today);
  if (days.length === 0) return false;
  const inMonth = rule.frequency === 'MONTHLY' ||
    (rule.frequency === 'YEARLY' && rule.months.length > 0);
  const inYear = rule.frequency === 'YEARLY' && rule.weeks.length === 0;
  if (!inMonth && !inYear) return true;
  const index = inMonth ? date.day : dayNo - dayNumber(date.year, 1, 1) + 1;
  const length = inMonth
    ? daysInMonth(date.year, date.month)
    : daysInYear(date.year);
  const fromStart = Math.ceil(index / 7);
  const fromEnd = -Math.ceil((length - index + 1) / 7);
  return days.some(({ ordinal }) =>
    ordinal === 0 || ordinal === fromStart || ordinal === fromEnd
  );
}

/** The parts of a rule that choose days. What the rule leaves open comes from its start. */
function dayTest(rule: Rule, startDay: number): DayTest {
  const start = civil(startDay);
  const { months, weeks, yearDays, monthDays, days, frequency } = rule;
  const choosesDay = yearDays.length + monthDays.length + days.length > 0;
  const sameWeekday = !choosesDay &&
    (frequency === 'WEEKLY' || (frequency === 'YEARLY' && weeks.length > 0));
  const sameDay = !choosesDay && !sameWeekday &&
    (frequency === 'MONTHLY' || frequency === 'YEARLY');
  const sameMonth = sameDay && frequency === 'YEARLY' && months.length === 0;
  return (date, dayNo) => {
    if (months.length > 0 && !months.includes(date.month)) return false;
    if (sameMonth && date.month !== start.month) return false;
    if (sameDay && date.day !== start.day) return false;
    if (sameWeekday && weekday(dayNo) !== weekday(startDay)) return false;
    if (monthDays.length > 0) {
      const length = daysInMonth(date.year, date.month);
      if (!hasIndex(monthDays, date.day, length)) return false;
    }
    if (yearDays.length > 0) {
      const index = dayNo - dayNumber(date.year, 1, 1) + 1;
      if (!hasIndex(yearDays, index, daysInYear(date.year))) return false;
    }
    if (weeks.length > 0) {
      const { week, weeks: total } = weekOf(dayNo, rule.weekStart);
      if (!hasIndex(weeks, week, total)) return false;
    }
    return days.length === 0 || isRuleDay(rule, date, dayNo);
  };
}

/** Every combination of the given days, hours, minutes and seconds, without building the list. */
function combine(
  days: number[],
  hours: number[],
  minutes: number[],
  seconds: number[],
): Candidates {
  const perMinute = seconds.length;
  const perHour = perMinute * minutes.length;
  const perDay = perHour * hours.length;
  return {
    size: days.length * perDay,
    at: (index) =>
      days[Math.floor(index / perDay)] * DAY +
      hours[Math.floor(index / perHour) % hours.length] * HOUR +
      minutes[Math.floor(index / perMinute) % minutes.length] * MINUTE +
      seconds[index % perMinute] * SECOND,
  };
}

/** The days of a month that pass the test. */
function daysOfMonth(year: number, month: number, test: DayTest): number[] {
  const first = dayNumber(year, month, 1);
  const length = daysInMonth(year, month);
  const found = [];
  for (let day = 1; day <= length; day++) {
    if (test({ year, month, day }, first + day - 1)) {
      found.push(first + day - 1);
    }
  }
  return found;
}

/** The days in each period of a rule that repeats daily or less often. */
function* dayPeriods(
  rule: Rule,
  startDay: number,
  window: Window,
  budget: Budget,
): Generator<number[]> {
  const start = civil(startDay);
  const { interval, frequency } = rule;
  const test = dayTest(rule, startDay);
  // With COUNT every date before the window has to be counted.
  const canSkip = rule.count === null && window.from > startDay * DAY;
  const fromDay = canSkip ? dayOfWall(window.from) : startDay;
  const from = civil(fromDay);
  const firstIndex = (elapsed: number) =>
    Math.max(0, Math.floor(elapsed / interval) - 1);
  const lastDay = Math.min(dayOfWall(window.to), dayNumber(MAX_YEAR, 12, 31));

  if (frequency === 'YEARLY') {
    const months = rule.months.length > 0
      ? rule.months
      : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    for (let i = firstIndex(from.year - start.year);; i++) {
      const year = start.year + i * interval;
      if (year > MAX_YEAR || dayNumber(year, 1, 1) > lastDay) return;
      budget.spend(months.length);
      yield months.flatMap((month) => daysOfMonth(year, month, test));
    }
  }
  if (frequency === 'MONTHLY') {
    const monthIndex = (date: Civil) => date.year * 12 + date.month - 1;
    for (let i = firstIndex(monthIndex(from) - monthIndex(start));; i++) {
      const index = monthIndex(start) + i * interval;
      const year = Math.floor(index / 12);
      const month = index % 12 + 1;
      if (year > MAX_YEAR || dayNumber(year, month, 1) > lastDay) return;
      budget.spend();
      yield daysOfMonth(year, month, test);
    }
  }
  const length = frequency === 'WEEKLY' ? 7 : 1;
  const first = frequency === 'WEEKLY'
    ? startDay - modulo(weekday(startDay) - rule.weekStart, 7)
    : startDay;
  const step = length * interval;
  for (let i = firstIndex((fromDay - first) / length);;) {
    const periodStart = first + i * step;
    if (periodStart > lastDay) return;
    budget.spend();
    const found = [];
    for (let day = periodStart; day < periodStart + length; day++) {
      if (test(civil(day), day)) found.push(day);
    }
    yield found;
    i++;
    const date = civil(periodStart);
    const isWrongMonth = frequency === 'DAILY' && rule.months.length > 0 &&
      !rule.months.includes(date.month);
    if (isWrongMonth) {
      const next = periodStart - date.day + 1 +
        daysInMonth(date.year, date.month);
      i = Math.max(i, Math.ceil((next - first) / step));
    }
  }
}

/** The dates of a rule that repeats daily or less often. For a date without time, times are ignored. */
function* daySets(
  rule: Rule,
  start: number,
  isDate: boolean,
  window: Window,
  budget: Budget,
): Generator<Candidates> {
  const time = modulo(start, DAY);
  const choose = (list: number[], fallback: number) =>
    isDate || list.length === 0 ? [fallback] : list;
  const hours = choose(rule.hours, Math.floor(time / HOUR));
  const minutes = choose(rule.minutes, Math.floor(time / MINUTE) % 60);
  const seconds = choose(rule.seconds, Math.floor(time / SECOND) % 60);
  for (const days of dayPeriods(rule, dayOfWall(start), window, budget)) {
    yield combine(days, hours, minutes, seconds);
  }
}

/** The dates of a rule that repeats hourly or more often. */
function* clockSets(
  rule: Rule,
  start: number,
  window: Window,
  budget: Budget,
): Generator<Candidates> {
  const unit = { HOURLY: HOUR, MINUTELY: MINUTE }[rule.frequency as string] ??
    SECOND;
  const test = dayTest(rule, dayOfWall(start));
  const first = Math.floor(start / unit) * unit;
  const step = unit * rule.interval;
  const last = Math.min(window.to, (dayNumber(MAX_YEAR, 12, 31) + 1) * DAY - 1);
  const choose = (list: number[], fallback: number) =>
    list.length === 0 ? [fallback] : list;
  const minutes = choose(rule.minutes, Math.floor(start / MINUTE) % 60);
  const seconds = choose(rule.seconds, modulo(Math.floor(start / SECOND), 60));
  const skips = rule.count === null && window.from > first;
  let index = skips ? Math.floor((window.from - first) / step) : 0;
  while (true) {
    const time = first + index * step;
    if (time > last) return;
    budget.spend();
    const next = nextAllowed(rule, test, time, unit);
    if (next > time) {
      index = Math.max(index + 1, Math.ceil((next - first) / step));
      continue;
    }
    if (unit === HOUR) yield clockTimes(time, minutes, seconds);
    else if (unit === MINUTE) yield clockTimes(time, [0], seconds);
    else yield clockTimes(time, [0], [0]);
    index++;
  }
}

function clockTimes(
  time: number,
  minutes: number[],
  seconds: number[],
): Candidates {
  const set = combine([0], [0], minutes, seconds);
  return { size: set.size, at: (index) => time + set.at(index) };
}

/** `time` if the rule allows it, else the start of the next day, hour or minute worth a look. */
function nextAllowed(
  rule: Rule,
  test: DayTest,
  time: number,
  unit: number,
): number {
  const day = dayOfWall(time);
  if (!test(civil(day), day)) return (day + 1) * DAY;
  const hour = Math.floor(time / HOUR);
  if (rule.hours.length > 0 && !rule.hours.includes(modulo(hour, 24))) {
    return (hour + 1) * HOUR;
  }
  const minute = Math.floor(time / MINUTE);
  const limitsMinutes = unit <= MINUTE && rule.minutes.length > 0;
  if (limitsMinutes && !rule.minutes.includes(modulo(minute, 60))) {
    return (minute + 1) * MINUTE;
  }
  const second = modulo(Math.floor(time / SECOND), 60);
  const limitsSeconds = unit === SECOND && rule.seconds.length > 0;
  return limitsSeconds && !rule.seconds.includes(second) ? time + 1 : time;
}

/** The indexes that BYSETPOS leaves, in order. */
function* chosenIndexes(size: number, positions: number[]): Generator<number> {
  if (positions.length === 0) {
    for (let index = 0; index < size; index++) yield index;
    return;
  }
  const indexes = positions.map((position) =>
    position > 0 ? position - 1 : size + position
  );
  yield* [...new Set(indexes)]
    .filter((index) => index >= 0 && index < size)
    .sort((a, b) => a - b);
}

/**
 * The start itself, which always is the first instance and counts for COUNT, then every later date of the
 * rule in order. The caller applies UNTIL, because that needs a time zone. Throws `Undecided` when the
 * budget is spent.
 */
export function* ruleStarts(
  rule: Rule,
  start: number,
  isDate: boolean,
  window: Window,
  budget: Budget,
): Generator<number> {
  yield start;
  if (rule.foreign) throw new Undecided('unsupported calendar system');
  let left = rule.count === null ? Infinity : rule.count - 1;
  if (left <= 0) return;
  const repeatsByClock = ['HOURLY', 'MINUTELY', 'SECONDLY']
    .includes(rule.frequency);
  const sets = repeatsByClock
    ? clockSets(rule, start, window, budget)
    : daySets(rule, start, isDate, window, budget);
  for (const set of sets) {
    for (const index of chosenIndexes(set.size, rule.positions)) {
      budget.spend();
      const wall = set.at(index);
      if (wall <= start) continue;
      if (wall > window.to) return;
      yield wall;
      if (--left <= 0) return;
    }
  }
}
