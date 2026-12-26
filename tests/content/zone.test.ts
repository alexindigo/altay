import { assertEquals, assertThrows } from '@std/assert';
import { DAY, HOUR } from '#altay/content/dates.ts';
import { Budget, ContentError, Undecided } from '#altay/content/limits.ts';
import { parseTree } from '#altay/content/lines.ts';
import {
  addDuration,
  namedZone,
  UTC,
  writtenZone,
  type Zone,
} from '#altay/content/zone.ts';
import { at, BERLIN, lines } from './text.ts';

function zone(list: string[], budget = new Budget()): Zone {
  return writtenZone(parseTree(lines(...list)), budget);
}

function part(name: string, ...list: string[]): string[] {
  return [`BEGIN:${name}`, ...list, `END:${name}`];
}

function custom(...list: string[]): string[] {
  return part('VTIMEZONE', 'TZID:Test', ...list);
}

Deno.test('a VTIMEZONE gives the same times as the zone of the system', () => {
  const written = zone(BERLIN);
  const named = namedZone('Europe/Berlin')!;
  for (let wall = at('19970101T003000'); wall < at('20400101T000000');) {
    assertEquals(written.toUtc(wall), named.toUtc(wall), String(wall));
    assertEquals(written.toWall(wall), named.toWall(wall), String(wall));
    wall += 11 * HOUR;
  }
});

for (
  const [name, berlin] of [
    ['written', zone(BERLIN)],
    ['named', namedZone('Europe/Berlin')!],
  ] as const
) {
  Deno.test(`times that come twice or never, ${name} zone`, () => {
    // Clocks go back from 03:00 to 02:00: the first 02:30 counts.
    assertEquals(berlin.toUtc(at('20261025T023000')), at('20261025T003000'));
    assertEquals(berlin.toUtc(at('20261025T030000')), at('20261025T020000'));
    // Clocks go from 02:00 to 03:00: 02:30 counts with the offset before.
    assertEquals(berlin.toUtc(at('20260329T023000')), at('20260329T013000'));
    assertEquals(berlin.toWall(at('20260329T013000')), at('20260329T033000'));
  });
}

Deno.test('RDATE with several values, UNTIL and the time before the first change', () => {
  const found = zone(custom(
    ...part(
      'DAYLIGHT',
      'DTSTART:20100401T000000',
      'RDATE:20110401T000000,20120401T000000',
      'TZOFFSETFROM:+0300',
      'TZOFFSETTO:+0400',
    ),
    ...part(
      'STANDARD',
      'DTSTART:20101001T000000',
      'RRULE:FREQ=YEARLY;UNTIL=20110930T200000Z',
      'TZOFFSETFROM:+0400',
      'TZOFFSETTO:+0300',
    ),
  ));
  const offset = (text: string) => (at(text) - found.toUtc(at(text))) / HOUR;
  assertEquals(
    ['2009', '2010', '2011', '2012', '2030'].map((y) =>
      offset(`${y}0701T000000`)
    ),
    [3, 4, 4, 4, 4],
  );
  assertEquals(offset('20111201T000000'), 3);
  assertEquals(offset('20121201T000000'), 4);
});

Deno.test('a zone that is not usable is refused', () => {
  const start = 'DTSTART:20100401T000000';
  for (
    const list of [
      custom(),
      custom(...part('STANDARD', start, 'TZOFFSETTO:+0100')),
      custom(...part('STANDARD', start, 'TZOFFSETFROM:+0100', 'TZOFFSETTO:x')),
    ]
  ) assertThrows(() => zone(list), ContentError);
});

Deno.test('a zone that changes every second ends', () => {
  const hostile = custom(...part(
    'STANDARD',
    'DTSTART:19700101T000000',
    'RRULE:FREQ=SECONDLY',
    'TZOFFSETFROM:+0000',
    'TZOFFSETTO:+0100',
  ));
  assertThrows(() => zone(hostile).toUtc(at('20260101T000000')), Undecided);
});

Deno.test('unknown names have no zone', () => {
  assertEquals(namedZone('Mars/Olympus'), null);
  assertEquals(namedZone(''), null);
});

Deno.test('days follow the clock on the wall, hours do not', () => {
  const berlin = zone(BERLIN);
  const start = berlin.toUtc(at('20260328T120000'));
  assertEquals(
    addDuration(start, { days: 1, time: 0 }, berlin) - start,
    DAY - HOUR,
  );
  assertEquals(addDuration(start, { days: 0, time: DAY }, berlin) - start, DAY);
  assertEquals(addDuration(0, { days: 1, time: HOUR }, UTC), DAY + HOUR);
});

Deno.test('the next change of the clock, in both kinds of zones', () => {
  const summer = at('20270328T010000');
  const winter = at('20271031T010000');
  for (const berlin of [zone(BERLIN), namedZone('Europe/Berlin')!]) {
    const from = at('20270101T000000');
    assertEquals(berlin.nextChange(from, winter), summer);
    assertEquals(berlin.nextChange(from, summer), summer);
    assertEquals(berlin.nextChange(from, summer - 1), null);
    assertEquals(berlin.nextChange(summer, winter), winter);
  }
  assertEquals(UTC.nextChange(0, Infinity), null);
});
