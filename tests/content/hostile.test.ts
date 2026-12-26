// Whatever an app sends, every call ends with an answer.
import { assertEquals } from '@std/assert';
import type { CompFilter } from '#altay/contract/content.ts';
import { content } from '#altay/content/content.ts';
import { at, BERLIN, calendar, component, event } from './text.ts';

const RANGE = { start: at('20260601T000000'), end: at('20260602T000000') };

function query(range: CompFilter['range'], alarm = false): CompFilter {
  const comp = (name: string, change: Partial<CompFilter>): CompFilter => ({
    name,
    absent: false,
    range: null,
    props: [],
    comps: [],
    ...change,
  });
  const inner = alarm ? { comps: [comp('VALARM', { range })] } : { range };
  return comp('VCALENDAR', { comps: [comp('VEVENT', inner)] });
}

const START = 'DTSTART:20260101T090000Z';
const many = (count: number, line: (index: number) => string[]) =>
  Array.from({ length: count }, (_, index) => line(index)).flat().join('\r\n');
const pad = (value: number) => String(value).padStart(2, '0');

const HOSTILE = {
  'a rule that never has a date': event(
    START,
    'RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30',
  ),
  'a rule that rarely passes': event(START, 'RRULE:FREQ=SECONDLY;BYSETPOS=2'),
  'every second': event(START, 'RRULE:FREQ=SECONDLY'),
  'every second, counted': event(START, 'RRULE:FREQ=SECONDLY;COUNT=999999999'),
  'a huge interval': event(
    START,
    'RRULE:FREQ=DAILY;INTERVAL=99999999999999999999',
  ),
  'many rules': event(
    START,
    many(2000, () => ['RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30']),
  ),
  'a huge duration': event(
    START,
    'DURATION:P999999999W',
    'RRULE:FREQ=SECONDLY',
  ),
  'many exceptions for all later dates': calendar(
    ...component('VEVENT', START, 'RRULE:FREQ=MINUTELY'),
    many(3000, (index) =>
      component(
        'VEVENT',
        `RECURRENCE-ID;RANGE=THISANDFUTURE:20260101T09${pad(index % 60)}${
          pad(Math.floor(index / 60))
        }Z`,
        START,
      )),
  ),
  'many extra dates': event(
    START,
    many(100_000, (index) => [
      `RDATE:2020${pad(index % 12 + 1)}${pad(index % 28 + 1)}T${
        pad(index % 24)
      }0000Z`,
    ]),
  ),
  'a zone that changes every second': calendar(
    ...BERLIN.map((line) =>
      line.startsWith('RRULE') ? 'RRULE:FREQ=SECONDLY' : line
    ),
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260101T090000',
      'RRULE:FREQ=DAILY',
    ),
  ),
  'an alarm that repeats very often': event(
    START,
    'RRULE:FREQ=SECONDLY',
    'BEGIN:VALARM',
    'TRIGGER:-P999999W',
    'REPEAT:999999999999',
    'DURATION:PT1S',
    'END:VALARM',
  ),
  'the last and the first year': event(
    'DTSTART:99991231T235959Z',
    'DTEND:00000101T000000Z',
    'RRULE:FREQ=DAILY',
  ),
  'names from JavaScript': event(
    START,
    'CONSTRUCTOR;TOSTRING=y:z',
    'X-A;CONSTRUCTOR=x;VALUE=CONSTRUCTOR:z',
    'X-A;__PROTO__=x:z',
    '__PROTO__:z',
    'EXDATE;VALUE=__PROTO__:20260101T090000Z',
    'HASOWNPROPERTY:z',
  ),
};

for (const [name, body] of Object.entries(HOSTILE)) {
  Deno.test(`ends: ${name}`, () => {
    assertEquals(content.inspect('text/calendar', body).kind, 'ok');
    for (
      const range of [RANGE, { start: null, end: RANGE.end }, {
        start: RANGE.start,
        end: null,
      }]
    ) {
      assertEquals(
        typeof content.matchesCalendar(body, query(range), null),
        'boolean',
      );
      assertEquals(
        typeof content.matchesCalendar(body, query(range, true), null),
        'boolean',
      );
    }
    const expanded = content.expand(body, RANGE);
    assertEquals(expanded?.startsWith('BEGIN:VCALENDAR') ?? true, true);
  });
}

Deno.test('when it takes too long to decide, an event is shown', () => {
  const body = event(START, 'RRULE:FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30');
  assertEquals(
    content.matchesCalendar(
      body,
      query({ start: RANGE.start, end: null }),
      null,
    ),
    true,
  );
  // A short range is decided within the limit.
  assertEquals(content.matchesCalendar(body, query(RANGE), null), false);
});

Deno.test('random damage gives an answer, never an error', () => {
  const body = calendar(
    ...BERLIN,
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260101T090000',
      'DTEND;TZID=Europe/Berlin:20260101T100000',
      'RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20270101T000000Z',
      'EXDATE;TZID=Europe/Berlin:20260113T090000',
      'RDATE;VALUE=PERIOD:20260114T220000Z/PT5H',
      'ATTENDEE;CN="Mira Holm";PARTSTAT=ACCEPTED:mailto:mira@altay.test',
      'BEGIN:VALARM',
      'TRIGGER;RELATED=END:-PT15M',
      'END:VALARM',
    ),
  );
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const pieces = [
    ':',
    ';',
    '=',
    ',',
    '"',
    '\r\n',
    ' ',
    '\\',
    '9',
    '-',
    'Z',
    '/',
    '',
    'BEGIN:',
    'P',
  ];
  let accepted = 0;
  for (let round = 0; round < 3000; round++) {
    let text = body;
    for (let i = 0; i <= random(3); i++) {
      const from = random(text.length);
      text = text.slice(0, from) + pieces[random(pieces.length)] +
        text.slice(from + random(4));
    }
    const result = content.inspect('text/calendar', text);
    if (result.kind === 'ok') accepted++;
    content.matchesCalendar(text, query(RANGE), text);
    content.matchesCalendar(text, query(RANGE, true), null);
    content.expand(text, RANGE);
    content.matchesContact(text, { test: 'allof', props: [] });
  }
  assertEquals(accepted > 100 && accepted < 2900, true, String(accepted));
});

Deno.test('a time far outside the calendar is no error', () => {
  for (const zone of [BERLIN, []]) {
    for (const duration of ['P100000000D', 'P999999999W', 'P3650000D']) {
      const body = calendar(
        ...zone,
        ...component(
          'VEVENT',
          'DTSTART;TZID=Europe/Berlin:20260105T090000',
          `DURATION:${duration}`,
          'BEGIN:VALARM',
          `TRIGGER;RELATED=END:${duration}`,
          'REPEAT:9',
          `DURATION:${duration}`,
          'END:VALARM',
        ),
      );
      assertEquals(content.matchesCalendar(body, query(RANGE), null), true);
      content.matchesCalendar(body, query(RANGE, true), null);
      content.expand(body, RANGE);
    }
  }
});
