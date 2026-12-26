// Calendar arithmetic on plain numbers.
//
// A day is the number of days since 1970-01-01. A wall time is what a clock on the wall shows, in
// milliseconds, counted as if that clock were in UTC. It has no time zone.

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** iCalendar years have four digits. */
export const MAX_YEAR = 9999;

export type Civil = { year: number; month: number; day: number };

/** The remainder that is never negative. */
export function modulo(value: number, by: number): number {
  return ((value % by) + by) % by;
}

/** Days since 1970-01-01 in the Gregorian calendar, also for years below 100. */
export function dayNumber(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) +
    day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

/** The inverse of `dayNumber`. */
export function civil(dayNo: number): Civil {
  const z = dayNo + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) / 365,
  );
  const dayOfYear = dayOfEra -
    (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const shifted = Math.floor((5 * dayOfYear + 2) / 153);
  const month = shifted < 10 ? shifted + 3 : shifted - 9;
  return {
    year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
    month,
    day: dayOfYear - Math.floor((153 * shifted + 2) / 5) + 1,
  };
}

export function daysInYear(year: number): number {
  return dayNumber(year + 1, 1, 1) - dayNumber(year, 1, 1);
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return daysInYear(year) - 337;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** 0 is Sunday. */
export function weekday(dayNo: number): number {
  return modulo(dayNo + 4, 7);
}

/** The first day of week 1: the first week with at least four days in the year. */
export function firstWeek(year: number, weekStart: number): number {
  const newYear = dayNumber(year, 1, 1);
  const before = modulo(weekday(newYear) - weekStart, 7);
  return newYear - before + (before > 3 ? 7 : 0);
}

/** The number of the week a day is in, and how many weeks that year of weeks has. */
export function weekOf(
  dayNo: number,
  weekStart: number,
): { week: number; weeks: number } {
  let { year } = civil(dayNo);
  if (dayNo < firstWeek(year, weekStart)) year--;
  else if (dayNo >= firstWeek(year + 1, weekStart)) year++;
  const first = firstWeek(year, weekStart);
  return {
    week: Math.floor((dayNo - first) / 7) + 1,
    weeks: (firstWeek(year + 1, weekStart) - first) / 7,
  };
}

/** The day a wall time is on. */
export function dayOfWall(wall: number): number {
  return Math.floor(wall / DAY);
}
