import { assertEquals } from '@std/assert';
import type {
  CalendarPropFilter,
  CompFilter,
  TextMatch,
} from '#altay/contract/content.ts';
import { content, floatingZone } from '#altay/content/content.ts';
import { Budget } from '#altay/content/limits.ts';
import { at, BERLIN, calendar, component, event, lines } from './text.ts';

function comp(name: string, change: Partial<CompFilter> = {}): CompFilter {
  return { name, absent: false, range: null, props: [], comps: [], ...change };
}

function prop(
  name: string,
  change: Partial<CalendarPropFilter> = {},
): CalendarPropFilter {
  return {
    name,
    absent: false,
    range: null,
    match: null,
    params: [],
    ...change,
  };
}

function contains(text: string, negate = false): TextMatch {
  return { text, negate, collation: 'i;ascii-casemap', type: 'contains' };
}

const between = (start: string, end: string) => ({
  start: at(start),
  end: at(end),
});

function finds(body: string, inner: CompFilter, zone: string | null = null) {
  return content.matchesCalendar(
    body,
    comp('VCALENDAR', { comps: [inner] }),
    zone,
  );
}

/** Whether an event takes place on a day, given as `20260105`, in UTC. */
function onDay(
  body: string,
  day: string,
  name = 'VEVENT',
  zone: string | null = null,
) {
  const range = between(`${day}T000000`, `${day}T235959`);
  return finds(body, comp(name, { range }), zone);
}

const WEEKLY = [
  'DTSTART;TZID=Europe/Berlin:20260105T090000',
  'DTEND;TZID=Europe/Berlin:20260105T100000',
  'RRULE:FREQ=WEEKLY',
];

Deno.test('components are defined or not', () => {
  const body = event('DTSTART:20260105T090000Z');
  assertEquals(content.matchesCalendar(body, comp('VCALENDAR'), null), true);
  assertEquals(
    content.matchesCalendar(body, comp('vcalendar', { absent: true }), null),
    false,
  );
  assertEquals(content.matchesCalendar(body, comp('VEVENT'), null), false);
  assertEquals(finds(body, comp('VEVENT')), true);
  assertEquals(finds(body, comp('VTODO')), false);
  assertEquals(finds(body, comp('VTODO', { absent: true })), true);
  assertEquals(
    finds(body, comp('VEVENT', { comps: [comp('VALARM', { absent: true })] })),
    true,
  );
  assertEquals(finds(body, comp('VEVENT', { comps: [comp('VALARM')] })), false);
});

Deno.test('properties: defined, text, parameters, all together', () => {
  const body = event(
    'DTSTART:20260105T090000Z',
    'SUMMARY:Garden party',
    'STATUS:CONFIRMED',
    'ATTENDEE;PARTSTAT=ACCEPTED:mailto:mira@altay.test',
    'ATTENDEE;PARTSTAT=DECLINED:mailto:tom@altay.test',
  );
  const has = (...props: CalendarPropFilter[]) =>
    finds(body, comp('VEVENT', { props }));
  assertEquals(has(prop('summary')), true);
  assertEquals(has(prop('LOCATION')), false);
  assertEquals(has(prop('LOCATION', { absent: true })), true);
  assertEquals(has(prop('SUMMARY', { match: contains('garden') })), true);
  assertEquals(
    has(prop('SUMMARY', { match: contains('garden') }), prop('LOCATION')),
    false,
  );
  assertEquals(
    has(prop('STATUS', { match: contains('CANCELLED', true) })),
    true,
  );
  assertEquals(has(prop('LOCATION', { match: contains('x', true) })), false);
  const answer = (who: string, state: string) =>
    has(prop('ATTENDEE', {
      match: contains(who),
      params: [{ name: 'PARTSTAT', absent: false, match: contains(state) }],
    }));
  assertEquals(answer('mira', 'accepted'), true);
  assertEquals(answer('mira', 'declined'), false);
});

Deno.test('a repeat rule keeps its local time when clocks change', () => {
  const body = calendar(...BERLIN, ...component('VEVENT', ...WEEKLY));
  const inHour = (start: string, end: string) =>
    finds(body, comp('VEVENT', { range: between(start, end) }));
  assertEquals(inHour('20260323T080000', '20260323T080100'), true);
  assertEquals(inHour('20260330T080000', '20260330T080100'), false);
  assertEquals(inHour('20260330T070000', '20260330T070100'), true);
  assertEquals(onDay(body, '20260331'), false);
  assertEquals(onDay(body, '20991228'), true);
  assertEquals(onDay(body, '20260104'), false);
});

Deno.test('a range can be open at each end', () => {
  const body = calendar(...BERLIN, ...component('VEVENT', ...WEEKLY));
  const open = (start: string | null, end: string | null) =>
    finds(
      body,
      comp('VEVENT', {
        range: { start: start && at(start), end: end && at(end) } as never,
      }),
    );
  assertEquals(open('20500101T000000', null), true);
  assertEquals(open(null, '20260105T080000'), false);
  assertEquals(open(null, '20260105T080001'), true);
});

Deno.test('UNTIL is in UTC and COUNT counts excluded dates', () => {
  const until = (time: string) =>
    calendar(
      ...BERLIN,
      ...component('VEVENT', ...WEEKLY).map((line) =>
        line === 'RRULE:FREQ=WEEKLY' ? `${line};UNTIL=${time}` : line
      ),
    );
  assertEquals(onDay(until('20260119T080000Z'), '20260119'), true);
  assertEquals(onDay(until('20260119T075959Z'), '20260119'), false);
  assertEquals(onDay(until('20260119'), '20260119'), true);
  const counted = event(
    'DTSTART:20260105T090000Z',
    'RRULE:FREQ=DAILY;COUNT=3',
    'EXDATE:20260106T090000Z',
  );
  const days = ['05', '06', '07', '08'].map((day) =>
    onDay(counted, `202601${day}`)
  );
  assertEquals(days, [true, false, true, false]);
});

Deno.test('EXDATE and RDATE in other forms', () => {
  const body = calendar(
    ...BERLIN,
    ...component(
      'VEVENT',
      ...WEEKLY,
      'EXDATE:20260112T080000Z',
      'EXDATE;VALUE=DATE:20260119,20260126',
      'RDATE;TZID=Europe/Berlin:20260107T090000,20260108T090000',
      'RDATE;VALUE=PERIOD:20260114T220000Z/PT5H',
    ),
  );
  const days = ['12', '19', '26', '07', '08', '14', '15', '16'];
  assertEquals(
    days.map((day) => onDay(body, `202601${day}`)),
    [false, false, false, true, true, true, true, false],
  );
  assertEquals(onDay(body, '20260202'), true);
});

Deno.test('a moved instance counts at its new time only', () => {
  const body = calendar(
    ...BERLIN,
    ...component('VEVENT', ...WEEKLY, 'SUMMARY:Choir'),
    ...component(
      'VEVENT',
      'RECURRENCE-ID;TZID=Europe/Berlin:20260112T090000',
      'DTSTART;TZID=Europe/Berlin:20260114T200000',
      'DURATION:PT1H',
      'SUMMARY:Choir evening',
    ),
  );
  assertEquals(
    ['05', '12', '14', '19'].map((day) => onDay(body, `202601${day}`)),
    [true, false, true, true],
  );
  // All conditions have to hold for the same component.
  const both = (day: string) =>
    finds(
      body,
      comp('VEVENT', {
        range: between(`${day}T000000`, `${day}T235959`),
        props: [prop('SUMMARY', { match: contains('evening') })],
      }),
    );
  assertEquals(both('20260114'), true);
  assertEquals(both('20260119'), false);
});

Deno.test('THISANDFUTURE moves the instances after it', () => {
  const body = event(
    'DTSTART:20260105T090000Z',
    'RRULE:FREQ=WEEKLY',
    'EXDATE:20260126T090000Z',
  )
    .replace(
      'END:VCALENDAR',
      [
        ...component(
          'VEVENT',
          'RECURRENCE-ID;RANGE=THISANDFUTURE:20260119T090000Z',
          'DTSTART:20260120T100000Z',
          'DURATION:PT1H',
        ),
        'END:VCALENDAR',
      ].join('\r\n'),
    );
  const days = ['0112', '0119', '0120', '0126', '0127', '0202', '0203'];
  assertEquals(
    days.map((day) => onDay(body, `2026${day}`)),
    [true, false, true, false, false, false, true],
  );
});

Deno.test('dates and floating times use the zone of the query', () => {
  const dated = event('DTSTART;VALUE=DATE:20260105', 'RRULE:FREQ=YEARLY');
  const floating = event('DTSTART:20260105T003000');
  const berlin = lines(...BERLIN);
  for (const zone of [berlin, calendar(...BERLIN)]) {
    // Midnight in Berlin is 23:00 in UTC on the day before.
    assertEquals(onDay(dated, '20270104', 'VEVENT', zone), true);
    assertEquals(onDay(floating, '20260104', 'VEVENT', zone), true);
    assertEquals(onDay(floating, '20260105', 'VEVENT', zone), false);
  }
  assertEquals(onDay(dated, '20270104'), false);
  assertEquals(onDay(floating, '20260105'), true);
  for (
    const broken of [
      '',
      'x',
      calendar(),
      lines('BEGIN:VTIMEZONE', 'END:VTIMEZONE'),
    ]
  ) {
    assertEquals(floatingZone(broken, new Budget()).toUtc(5), 5);
  }
});

Deno.test('a zone without a description is taken from the system', () => {
  const named = event('DTSTART;TZID=America/New_York:20260105T200000');
  assertEquals(onDay(named, '20260106'), true);
});

Deno.test('alarms before the start, after the end, and of a task with only DUE', () => {
  const alarm = (
    trigger: string,
  ) => ['BEGIN:VALARM', 'ACTION:DISPLAY', trigger, 'END:VALARM'];
  const rings = (name: string, list: string[], start: string, end: string) =>
    finds(
      calendar(...component(name, ...list)),
      comp(name, { comps: [comp('VALARM', { range: between(start, end) })] }),
    );
  const daily = [
    'DTSTART:20260105T090000Z',
    'DTEND:20260105T100000Z',
    'RRULE:FREQ=DAILY',
  ];
  const before = [...daily, ...alarm('TRIGGER:-P2DT15M')];
  assertEquals(
    rings('VEVENT', before, '20260201T084500', '20260201T084501'),
    true,
  );
  assertEquals(
    rings('VEVENT', before, '20260201T084501', '20260201T120000'),
    false,
  );
  assertEquals(
    rings('VEVENT', before, '20260103T000000', '20260103T084500'),
    false,
  );
  assertEquals(
    rings('VEVENT', before, '20260103T000000', '20260103T084501'),
    true,
  );
  const after = [...daily, ...alarm('TRIGGER;RELATED=END:PT5M')];
  assertEquals(
    rings('VEVENT', after, '20260110T100500', '20260110T100501'),
    true,
  );
  const fixed = [
    ...daily,
    ...alarm('TRIGGER;VALUE=DATE-TIME:20260102T070000Z'),
  ];
  assertEquals(
    rings('VEVENT', fixed, '20260102T070000', '20260102T080000'),
    true,
  );
  assertEquals(
    rings('VEVENT', fixed, '20260103T070000', '20260103T080000'),
    false,
  );
  // As in the example of RFC 4791, section 7.8.5.
  const task = [
    'DUE:20260106T170000Z',
    ...alarm('TRIGGER;RELATED=START:-PT10M'),
  ];
  assertEquals(
    rings('VTODO', task, '20260106T100000', '20260107T100000'),
    true,
  );
  assertEquals(
    rings('VTODO', task, '20260106T165001', '20260107T100000'),
    false,
  );
});

Deno.test('time ranges on properties use the values of each instance', () => {
  const body = event(
    'DTSTART:20260105T090000Z',
    'DURATION:PT1H',
    'RRULE:FREQ=DAILY',
    'CREATED:20250101T120000Z',
  );
  const has = (name: string, start: string, end: string) =>
    finds(
      body,
      comp('VEVENT', { props: [prop(name, { range: between(start, end) })] }),
    );
  assertEquals(has('DTSTART', '20260301T090000', '20260301T090001'), true);
  assertEquals(has('DTSTART', '20260301T090001', '20260301T100000'), false);
  assertEquals(has('DTEND', '20260301T100000', '20260301T100001'), true);
  assertEquals(has('CREATED', '20250101T120000', '20250101T120001'), true);
  assertEquals(has('CREATED', '20250101T120001', '20250102T000000'), false);
  assertEquals(
    has('LAST-MODIFIED', '20250101T120000', '20270101T120001'),
    false,
  );
  assertEquals(has('SUMMARY', '20250101T120000', '20270101T120001'), false);
});

Deno.test('a time range on other components never matches', () => {
  const body = calendar(...BERLIN, ...component('VEVENT', ...WEEKLY));
  const range = between('20260101T000000', '20270101T000000');
  assertEquals(finds(body, comp('VTIMEZONE', { range })), false);
  assertEquals(
    content.matchesCalendar(body, comp('VCALENDAR', { range }), null),
    false,
  );
});

Deno.test('a time that cannot be read is in every range', () => {
  const start = 'DTSTART:20260105T090000Z';
  for (
    const list of [
      [],
      ['DTSTART'],
      ['DTSTART:soon'],
      ['DTSTART;TZID=Nowhere:20260105T200000'],
      [start, 'DTEND:later'],
      [start, 'DURATION:long'],
      [start, 'RRULE:FREQ=SOMETIMES'],
      [start, 'RRULE:INTERVAL=2'],
      [start, 'RRULE:FREQ=DAILY;UNTIL=never'],
      [start, 'RRULE:RSCALE=CHINESE;FREQ=YEARLY'],
      [start, 'EXDATE:x'],
      [start, 'RDATE:x'],
      [start, 'RECURRENCE-ID:x'],
      [start, start],
    ]
  ) assertEquals(onDay(event(...list), '20300101'), true, list.join());
});

Deno.test('a time that cannot be read does not change other conditions', () => {
  const body = event('DTSTART:soon', 'CREATED:x', 'SUMMARY:Choir');
  const range = between('20300101T000000', '20300102T000000');
  const has = (text: string, name: string) =>
    finds(
      body,
      comp('VEVENT', {
        range,
        props: [
          prop('SUMMARY', { match: contains(text) }),
          prop(name, { range }),
        ],
      }),
    );
  assertEquals(has('choir', 'DTSTART'), true);
  assertEquals(has('choir', 'CREATED'), true);
  assertEquals(has('tennis', 'CREATED'), false);
  assertEquals(finds(body, comp('VTODO', { range })), false);
});

Deno.test('an alarm that cannot be read is in every range', () => {
  const range = between('20300101T000000', '20300102T000000');
  for (const trigger of ['TRIGGER:soon', 'ACTION:AUDIO']) {
    const body = event(
      'DTSTART:20260105T090000Z',
      'BEGIN:VALARM',
      trigger,
      'END:VALARM',
    );
    const alarms = comp('VEVENT', { comps: [comp('VALARM', { range })] });
    assertEquals(finds(body, alarms), true);
  }
});

Deno.test('text that is not readable matches', () => {
  assertEquals(content.matchesCalendar('hello', comp('VCALENDAR'), null), true);
});

Deno.test('a rule in lowercase is read, and VALUE can be asked for', () => {
  const body = event(
    'DTSTART;VALUE=DATE:20260105',
    'RRULE:freq=weekly;byday=mo',
  );
  assertEquals(onDay(body, '20260112'), true);
  assertEquals(onDay(body, '20260113'), false);
  const typed = (value: string) =>
    finds(
      body,
      comp('VEVENT', {
        props: [prop('DTSTART', {
          params: [{ name: 'VALUE', absent: false, match: contains(value) }],
        })],
      }),
    );
  assertEquals(typed('DATE'), true);
  assertEquals(typed('PERIOD'), false);
});

Deno.test('a TZID with escapes is the same as one in quotes', () => {
  const zone = BERLIN.map((line) =>
    line.startsWith('TZID') ? 'TZID:Home\\, Berlin' : line
  );
  const body = calendar(
    ...zone,
    ...component('VEVENT', 'DTSTART;TZID="Home, Berlin":20260105T003000'),
  );
  assertEquals(onDay(body, '20260104'), true);
  assertEquals(onDay(body, '20260105'), false);
});

Deno.test('an alarm that repeats after a day keeps its local time', () => {
  const body = calendar(
    ...BERLIN,
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260328T090000',
      'BEGIN:VALARM',
      'TRIGGER:PT0S',
      'REPEAT:3',
      'DURATION:P1D',
      'END:VALARM',
    ),
  );
  const rings = (start: string, end: string) =>
    finds(
      body,
      comp('VEVENT', {
        comps: [comp('VALARM', { range: between(start, end) })],
      }),
    );
  assertEquals(rings('20260328T080000', '20260328T080001'), true);
  assertEquals(rings('20260329T070000', '20260329T070001'), true);
  assertEquals(rings('20260329T080000', '20260329T080001'), false);
  assertEquals(rings('20260331T070000', '20260331T070001'), true);
  assertEquals(rings('20260401T000000', '20260501T000000'), false);
});
