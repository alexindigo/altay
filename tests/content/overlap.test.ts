// The tables of RFC 4791, section 9.9, row by row, at the edges of the range.
import { assertEquals, assertThrows } from '@std/assert';
import type { TimeRange } from '#altay/contract/content.ts';
import { content } from '#altay/content/content.ts';
import {
  alarmOverlaps,
  readAlarm,
  utcProperty,
} from '#altay/content/overlap.ts';
import { ContentError } from '#altay/content/limits.ts';
import { parseTree } from '#altay/content/lines.ts';
import { UTC } from '#altay/content/zone.ts';
import { at, calendar, component, lines } from './text.ts';

type Edge = string | null;

function range(start: Edge, end: Edge): TimeRange {
  const time = (edge: Edge) => edge === null ? null : at(`20260105T${edge}00`);
  return { start: time(start), end: time(end) };
}

function overlaps(name: string, list: string[], start: Edge, end: Edge) {
  const inner = {
    name,
    absent: false,
    range: range(start, end),
    props: [],
    comps: [],
  };
  const filter = {
    name: 'VCALENDAR',
    absent: false,
    range: null,
    props: [],
    comps: [inner],
  };
  return content.matchesCalendar(
    calendar(...component(name, ...list)),
    filter,
    null,
  );
}

/** `yes` and `no` are ranges on 2026-01-05, as `start-end`. */
function row(
  title: string,
  name: string,
  list: string[],
  yes: string[],
  no: string[],
) {
  Deno.test(`${name} ${title}`, () => {
    for (const [ranges, expected] of [[yes, true], [no, false]] as const) {
      for (const text of ranges) {
        const [start, end] = text.split('-').map((edge) => edge || null);
        assertEquals(overlaps(name, list, start, end), expected, text);
      }
    }
  });
}

const NINE = 'DTSTART:20260105T090000Z';
const TIMED = {
  yes: ['0800-0901', '0959-1100', '0900-1000', '0915-0930', '-0901', '0959-'],
  no: ['0800-0900', '1000-1100', '-0900', '1000-'],
};
const POINT = {
  yes: ['0900-0901', '0800-0901', '0900-', '-0901'],
  no: ['0800-0900', '0901-1000'],
};

row(
  'with DTEND',
  'VEVENT',
  [NINE, 'DTEND:20260105T100000Z'],
  TIMED.yes,
  TIMED.no,
);
row('with DURATION', 'VEVENT', [NINE, 'DURATION:PT1H'], TIMED.yes, TIMED.no);
row(
  'with a DURATION of zero',
  'VEVENT',
  [NINE, 'DURATION:PT0S'],
  POINT.yes,
  POINT.no,
);
row('with only a start', 'VEVENT', [NINE], POINT.yes, POINT.no);
row('with an end at its start', 'VEVENT', [NINE, 'DTEND:20260105T090000Z'], [
  '0800-0901',
], ['0900-0901']);
row('on a day', 'VEVENT', ['DTSTART;VALUE=DATE:20260105'], [
  '0000-0001',
  '2359-',
], ['-0000']);
row('on the day before', 'VEVENT', ['DTSTART;VALUE=DATE:20260104'], ['-0000'], [
  '0000-0001',
]);

row('with DURATION', 'VTODO', [NINE, 'DURATION:PT1H'], [
  '0800-0901',
  '1000-1100',
], ['0800-0900', '1001-1100']);
row('with DTSTART and DUE', 'VTODO', [NINE, 'DUE:20260105T100000Z'], [
  '0800-0901',
  '0959-1100',
], ['0800-0900', '1000-1100']);
row('with DUE at its start', 'VTODO', [NINE, 'DUE:20260105T090000Z'], [
  '0900-0901',
  '0800-0900',
], ['0901-1000']);
row('with DTSTART', 'VTODO', [NINE], POINT.yes, POINT.no);
row('with DUE', 'VTODO', ['DUE:20260105T090000Z'], ['0800-0900', '0859-0901'], [
  '0900-1000',
  '0800-0859',
]);

const CREATED = 'CREATED:20260105T090000Z';
const COMPLETED = 'COMPLETED:20260105T100000Z';
row('with CREATED and COMPLETED', 'VTODO', [CREATED, COMPLETED], [
  '0800-0900',
  '1000-1100',
  '0930-0931',
], ['1001-1100', '0800-0859']);
row('with COMPLETED', 'VTODO', [COMPLETED], ['0900-1000', '1000-1100'], [
  '1001-1100',
  '0900-0959',
]);
row('with CREATED', 'VTODO', [CREATED], ['0900-0901', '1200-1300'], [
  '0800-0900',
]);
row('without dates', 'VTODO', [], ['0800-0900', '-0900', '0900-'], []);

row('with a time', 'VJOURNAL', [NINE], POINT.yes, POINT.no);
row('on a day', 'VJOURNAL', ['DTSTART;VALUE=DATE:20260105'], [
  '0000-0001',
  '2359-',
], ['-0000']);
row('without a start', 'VJOURNAL', [], [], ['0800-0900', '-0900', '0900-']);

Deno.test('an alarm goes off again after each pause', () => {
  const alarm = readAlarm(parseTree(lines(
    'BEGIN:VALARM',
    'TRIGGER;VALUE=DATE-TIME:20260105T090000Z',
    'REPEAT:3',
    'DURATION:PT10M',
    'END:VALARM',
  )));
  const inRange = (start: string, end: string) => {
    const { start: from, end: to } = range(start, end);
    return alarmOverlaps(alarm, at('20260105T090000'), UTC, {
      start: from!,
      end: to!,
    });
  };
  assertEquals(inRange('0900', '0901'), true);
  assertEquals(inRange('0901', '0910'), false);
  assertEquals(inRange('0921', '0931'), true);
  assertEquals(inRange('0931', '1200'), false);
  assertEquals(inRange('0800', '0900'), false);
});

Deno.test('an alarm that cannot be read is not guessed', () => {
  const good = 'TRIGGER:-PT5M';
  for (
    const list of [
      [],
      ['TRIGGER:soon'],
      [good, 'REPEAT:often', 'DURATION:PT5M'],
      [good, 'REPEAT:2', 'DURATION:long'],
    ]
  ) {
    const text = lines('BEGIN:VALARM', ...list, 'END:VALARM');
    assertThrows(() => readAlarm(parseTree(text)), ContentError);
  }
  const once = lines('BEGIN:VALARM', good, 'REPEAT:2', 'END:VALARM');
  assertEquals(readAlarm(parseTree(once)).repeats, 0);
});

Deno.test('CREATED is missing, read or refused', () => {
  const created = (...list: string[]) =>
    utcProperty(
      parseTree(calendar(...component('VTODO', ...list))).components[0],
      'created',
    );
  assertEquals(created(), null);
  assertEquals(created(CREATED), at('20260105T090000'));
  assertThrows(() => created('CREATED:x'), ContentError);
});
