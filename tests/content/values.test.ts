import { assertEquals, assertThrows } from '@std/assert';
import { DAY, HOUR, MINUTE, SECOND } from '#altay/content/dates.ts';
import { ContentError } from '#altay/content/limits.ts';
import {
  readDuration,
  readOffset,
  readWritten,
  roughLength,
  writeWritten,
} from '#altay/content/values.ts';
import { at } from './text.ts';

Deno.test('dates and times are read in both forms', () => {
  const wall = at('20260105T090807');
  for (const text of ['20260105T090807', '2026-01-05T09:08:07']) {
    assertEquals(readWritten(text), { wall, isDate: false, isUtc: false });
    assertEquals(readWritten(`${text}Z`), { wall, isDate: false, isUtc: true });
  }
  const day = { wall: at('20260105T000000'), isDate: true, isUtc: false };
  // The last form is what ical.js makes of a date that is not marked as one.
  for (const text of ['20260105', '2026-01-05', '2026-01-05T::']) {
    assertEquals(readWritten(text), day);
  }
  assertEquals(readWritten('20161231T235960Z').wall, at('20161231T235959'));
});

Deno.test('dates that do not exist are refused', () => {
  for (
    const text of [
      '20260230',
      '20261301',
      '20260100',
      '20260105T240000',
      '20260105T096000',
      '20260105T090000+0100',
      'tomorrow',
      '',
      undefined,
    ]
  ) assertThrows(() => readWritten(text), ContentError);
});

Deno.test('written values are read back the same', () => {
  for (const text of ['00990301', '20260105T090807Z', '16010101T000000']) {
    assertEquals(writeWritten(readWritten(text)), text);
  }
});

Deno.test('durations keep days apart from exact time', () => {
  assertEquals(readDuration('P1W'), { days: 7, time: 0 });
  assertEquals(readDuration('-P1DT2H3M4S'), {
    days: -1,
    time: -(2 * HOUR + 3 * MINUTE + 4 * SECOND),
  });
  assertEquals(readDuration('+PT15M'), { days: 0, time: 15 * MINUTE });
  assertEquals(roughLength({ days: 2, time: HOUR }), 2 * DAY + HOUR);
  assertEquals(readDuration('PT0000000001S'), { days: 0, time: SECOND });
  // More than all the years that a date can have.
  for (const text of ['P3660000D', 'PT99999999999999999999H']) {
    assertEquals(readDuration(text), null);
  }
  for (const text of ['P', 'PT', '15M', '2026-01-05T09:08:07Z', undefined]) {
    assertEquals(readDuration(text), null);
  }
});

Deno.test('offsets from UTC', () => {
  assertEquals(readOffset('+05:30'), 5 * HOUR + 30 * MINUTE);
  assertEquals(readOffset('-00:53:28'), -(53 * MINUTE + 28 * SECOND));
  for (const text of ['+24:00', '0100', '']) {
    assertThrows(() => readOffset(text), ContentError);
  }
});
