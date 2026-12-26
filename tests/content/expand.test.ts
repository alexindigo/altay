import { assertEquals, assertNotMatch } from '@std/assert';
import { content } from '#altay/content/content.ts';
import { at, BERLIN, calendar, card, component, event } from './text.ts';

function expand(body: string, start: string, end: string): string[] {
  const text = content.expand(body, { start: at(start), end: at(end) })!;
  assertNotMatch(text, /RRULE|EXDATE|RDATE|TZID|VTIMEZONE/);
  assertEquals(content.expand(text, { start: at(start), end: at(end) }), text);
  return text.trimEnd().split('\r\n').slice(3, -1);
}

Deno.test('instances and exceptions, as in RFC 4791, section 7.8.3', () => {
  const body = calendar(
    ...BERLIN,
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260102T120000',
      'DURATION:PT1H',
      'RRULE:FREQ=DAILY;COUNT=5',
      'SUMMARY:Rehearsal',
    ),
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260104T140000',
      'DURATION:PT1H',
      'RECURRENCE-ID;TZID=Europe/Berlin:20260104T120000',
      'SUMMARY:Late rehearsal',
    ),
  );
  assertEquals(expand(body, '20260103T000000', '20260105T000000'), [
    'BEGIN:VEVENT',
    'UID:one@altay.test',
    'DTSTART:20260103T110000Z',
    'DURATION:PT1H',
    'SUMMARY:Rehearsal',
    'RECURRENCE-ID:20260103T110000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:one@altay.test',
    'DTSTART:20260104T130000Z',
    'DURATION:PT1H',
    'SUMMARY:Late rehearsal',
    'RECURRENCE-ID:20260104T110000Z',
    'END:VEVENT',
  ]);
});

Deno.test('the first instance has no RECURRENCE-ID, and duplicates come once', () => {
  const found = expand(
    event(
      'DTSTART:20260102T120000Z',
      'RRULE:FREQ=DAILY',
      'RDATE:20260103T120000Z',
    ),
    '20260102T000000',
    '20260104T000000',
  );
  assertEquals(found.filter((line) => /^(DTSTART|RECURRENCE)/.test(line)), [
    'DTSTART:20260102T120000Z',
    'DTSTART:20260103T120000Z',
    'RECURRENCE-ID:20260103T120000Z',
  ]);
});

Deno.test('dates stay dates and floating times stay floating', () => {
  const dated = event(
    'DTSTART;VALUE=DATE:20260102',
    'DTEND;VALUE=DATE:20260104',
    'RRULE:FREQ=WEEKLY',
  );
  assertEquals(
    expand(dated, '20260110T000000', '20260111T000000').slice(2, 5),
    [
      'DTSTART;VALUE=DATE:20260109',
      'DTEND;VALUE=DATE:20260111',
      'RECURRENCE-ID;VALUE=DATE:20260109',
    ],
  );
  const floating = event('DTSTART:20260102T120000', 'RRULE:FREQ=DAILY');
  assertEquals(
    expand(floating, '20260103T000000', '20260104T000000').slice(2, 4),
    [
      'DTSTART:20260103T120000',
      'RECURRENCE-ID:20260103T120000',
    ],
  );
});

Deno.test('other times lose their zone too, also in alarms and unknown properties', () => {
  const body = calendar(
    ...BERLIN,
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260702T120000',
      'DTEND;TZID=Europe/Berlin:20260702T130000',
      'X-LEAVE;TZID=Europe/Berlin:20260702T113000',
      'X-PLACE;TZID=Europe/Berlin:harbour',
      'BEGIN:VALARM',
      'TRIGGER:-PT5M',
      'X-SEEN;VALUE=DATE-TIME;TZID=Europe/Berlin:20260702T110000',
      'END:VALARM',
    ),
  );
  assertEquals(expand(body, '20260702T000000', '20260703T000000'), [
    'BEGIN:VEVENT',
    'UID:one@altay.test',
    'DTSTART:20260702T100000Z',
    'DTEND:20260702T110000Z',
    'X-LEAVE:20260702T093000Z',
    'X-PLACE:harbour',
    'BEGIN:VALARM',
    'TRIGGER:-PT5M',
    'X-SEEN;VALUE=DATE-TIME:20260702T090000Z',
    'END:VALARM',
    'END:VEVENT',
  ]);
});

Deno.test('a day across a clock change is written as exact time', () => {
  const body = calendar(
    ...BERLIN,
    ...component(
      'VEVENT',
      'DTSTART;TZID=Europe/Berlin:20260327T120000',
      'DURATION:P1D',
      'RRULE:FREQ=DAILY',
    ),
  );
  const found = expand(body, '20260327T120000', '20260329T080000');
  assertEquals(
    found.filter((line) => line.startsWith('DURATION')),
    ['DURATION:P1D', 'DURATION:PT82800S'],
  );
});

Deno.test('the end of an RDATE period is kept', () => {
  const body = event(
    'DTSTART:20260102T120000Z',
    'RDATE;VALUE=PERIOD:20260105T080000Z/PT3H',
  );
  assertEquals(expand(body, '20260105T000000', '20260106T000000').slice(2, 5), [
    'DTSTART:20260105T080000Z',
    'DTEND:20260105T110000Z',
    'RECURRENCE-ID:20260105T080000Z',
  ]);
});

Deno.test('THISANDFUTURE gives its content and shift to later instances', () => {
  const body = calendar(
    ...component(
      'VEVENT',
      'DTSTART:20260105T090000Z',
      'RRULE:FREQ=WEEKLY',
      'SUMMARY:Old',
    ),
    ...component(
      'VEVENT',
      'RECURRENCE-ID;RANGE=THISANDFUTURE:20260112T090000Z',
      'DTSTART:20260112T100000Z',
      'SUMMARY:New',
    ),
  );
  assertEquals(
    expand(body, '20260119T000000', '20260120T000000').slice(2, -1),
    [
      'DTSTART:20260119T100000Z',
      'SUMMARY:New',
      'RECURRENCE-ID:20260119T090000Z',
    ],
  );
});

Deno.test('items outside the range are left out, and tasks without dates stay', () => {
  const body = event('DTSTART:20260102T120000Z');
  assertEquals(expand(body, '20270101T000000', '20270201T000000'), []);
  const task = component('VTODO', 'SUMMARY:Paint the fence');
  assertEquals(
    expand(calendar(...task), '20270101T000000', '20270201T000000'),
    task,
  );
});

Deno.test('what cannot be read comes back unchanged', () => {
  const range = { start: at('20260101T000000'), end: at('20260201T000000') };
  for (
    const text of [
      'hello',
      card('FN:Mira Holm'),
      event('DTSTART:soon'),
      event('DTSTART:20260105T090000Z', 'RRULE:FREQ=SOMETIMES'),
      event('DTSTART;TZID=Nowhere:20260105T200000'),
    ]
  ) assertEquals(content.expand(text, range), text);
});

Deno.test('lines that are not about time stay exactly as they are', () => {
  const lines = [
    'ATTENDEE;RSVP;CN="Holm, Mira";PARTSTAT=accepted:mailto:mira@altay.test',
    'X-ODD;VALUE=INTEGER:five\\\\, six',
    'just some words',
  ];
  const body = event('DTSTART:20260105T090000Z', ...lines);
  assertEquals(
    expand(body, '20260105T000000', '20260106T000000').slice(3, -1),
    lines,
  );
});

Deno.test('an answer that would be too large is null', () => {
  const range = { start: at('20260101T000000'), end: at('20270101T000000') };
  const minutes = event(
    'DTSTART:20260101T000000Z',
    'RRULE:FREQ=MINUTELY',
    `DESCRIPTION:${'x'.repeat(1024 * 1024)}`,
  );
  const seconds = event('DTSTART:20260101T000000Z', 'RRULE:FREQ=SECONDLY');
  assertEquals(content.expand(minutes, range), null);
  assertEquals(content.expand(seconds, range), null);
});

const inBerlin = (name: string, ...list: string[]) =>
  calendar(...BERLIN, ...component(name, ...list));

Deno.test('an end in the hour that comes twice keeps the right one', () => {
  for (const [name, end] of [['VEVENT', 'DTEND'], ['VTODO', 'DUE']]) {
    const body = inBerlin(
      name,
      'DTSTART;TZID=Europe/Berlin:20261024T023000',
      `${end};TZID=Europe/Berlin:20261024T033000`,
      'RRULE:FREQ=DAILY',
    );
    assertEquals(
      expand(body, '20261025T000000', '20261025T120000').slice(2, 4),
      ['DTSTART:20261025T003000Z', `${end}:20261025T013000Z`],
    );
  }
});

Deno.test('the end of an RDATE period has the name and form that fit', () => {
  const period = 'RDATE;VALUE=PERIOD:20260105T080000';
  const day = ['20260105T000000', '20260106T000000'] as const;
  const task = calendar(
    ...component('VTODO', 'DTSTART:20260102T120000Z', `${period}Z/PT3H`),
  );
  assertEquals(expand(task, ...day)[3], 'DUE:20260105T110000Z');
  const floating = event('DTSTART:20260102T120000', `${period}/PT3H`);
  assertEquals(expand(floating, ...day).slice(2, 4), [
    'DTSTART:20260105T080000',
    'DTEND:20260105T110000',
  ]);
});

Deno.test('an alarm some days away goes off at the same moment as before', () => {
  const triggers = (...list: string[]) =>
    expand(
      inBerlin(
        'VEVENT',
        ...list,
        'BEGIN:VALARM',
        'TRIGGER:-P1D',
        'END:VALARM',
        'BEGIN:VALARM',
        'TRIGGER;RELATED=END:-P1DT1H',
        'END:VALARM',
        'BEGIN:VALARM',
        'TRIGGER:-PT5M',
        'END:VALARM',
      ),
      '20260329T000000',
      '20260401T000000',
    ).filter((line) => line.startsWith('TRIGGER'));
  const times = [
    'DTSTART;TZID=Europe/Berlin:20260329T120000',
    'DTEND;TZID=Europe/Berlin:20260329T130000',
  ];
  // The clocks changed in the night before, so that day has only 23 hours.
  assertEquals(triggers(...times), [
    'TRIGGER:-PT82800S',
    'TRIGGER;RELATED=END:-PT86400S',
    'TRIGGER:-PT5M',
  ]);
  const later = times.map((line) => line.replace('0329', '0331'));
  assertEquals(triggers(...later), [
    'TRIGGER:-P1D',
    'TRIGGER;RELATED=END:-P1DT1H',
    'TRIGGER:-PT5M',
  ]);
});

Deno.test('the largest size includes the lines of the calendar itself', () => {
  const day = { start: at('20260101T000000'), end: at('20260102T000000') };
  const name = `X-WR-CALNAME:${'x'.repeat(2 * 1024 * 1024)}`;
  const minutes = component(
    'VEVENT',
    'DTSTART:20260101T000000Z',
    'RRULE:FREQ=MINUTELY;COUNT=31',
    `DESCRIPTION:${'x'.repeat(1000 * 1024)}`,
  );
  assertEquals(content.expand(calendar(...minutes), day) === null, false);
  assertEquals(content.expand(calendar(name, ...minutes), day), null);
});
