import { assertEquals } from '@std/assert';
import {
  civil,
  DAY,
  dayNumber,
  dayOfWall,
  daysInMonth,
  daysInYear,
  firstWeek,
  modulo,
  weekday,
  weekOf,
} from '#altay/content/dates.ts';

Deno.test('day numbers agree with the JavaScript calendar in both directions', () => {
  for (let day = -800_000; day < 2_900_000; day += 997) {
    const date = new Date(day * DAY);
    const expected = {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
    };
    assertEquals(civil(day), expected);
    assertEquals(dayNumber(expected.year, expected.month, expected.day), day);
    assertEquals(weekday(day), date.getUTCDay());
  }
});

Deno.test('months and years have the right length', () => {
  assertEquals([2024, 2026, 1900, 2000].map(daysInYear), [366, 365, 365, 366]);
  assertEquals(daysInMonth(2024, 2), 29);
  assertEquals(daysInMonth(2026, 2), 28);
  assertEquals(daysInMonth(2026, 4), 30);
  assertEquals(daysInMonth(2026, 12), 31);
});

Deno.test('week 1 is the first one with four days in the year', () => {
  assertEquals(civil(firstWeek(2026, 1)), { year: 2025, month: 12, day: 29 });
  assertEquals(civil(firstWeek(2027, 1)), { year: 2027, month: 1, day: 4 });
  assertEquals(weekOf(dayNumber(2025, 12, 31), 1), { week: 1, weeks: 53 });
  assertEquals(weekOf(dayNumber(2027, 1, 3), 1), { week: 53, weeks: 53 });
  assertEquals(weekOf(dayNumber(2025, 6, 1), 1), { week: 22, weeks: 52 });
});

Deno.test('remainders and days are right before 1970', () => {
  assertEquals(modulo(-1, 7), 6);
  assertEquals(dayOfWall(-1), -1);
  assertEquals(dayOfWall(DAY), 1);
});
