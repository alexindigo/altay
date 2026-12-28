import { assert, assertEquals } from '@std/assert';
import {
  contentOf,
  hasOtherDifferences,
  kindOf,
  timeOf,
} from '#altay/admin/item-content.ts';
import { ruleText } from '#altay/admin/repeat-text.ts';

const calendar = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join(
    '\r\n',
  );
const event = (...lines: string[]) =>
  calendar('BEGIN:VEVENT', 'UID:u', ...lines, 'END:VEVENT');
const card = (...lines: string[]) =>
  ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD', ''].join('\r\n');
const at = (date: string, time: string | null, zone: string | null) => ({
  date,
  time,
  zone,
});

Deno.test('an event with everything', () => {
  const body = event(
    'SUMMARY:Rehearsal\\, last one',
    'DTSTART;TZID=Europe/Oslo:20261227T170000',
    'DTEND;TZID=Europe/Oslo:20261227T180000',
    'LOCATION:Cedar Hall',
    'DESCRIPTION:Bring notes\\nand water',
    'RRULE:FREQ=WEEKLY;BYDAY=SU;UNTIL=20270131T000000Z',
    'EXDATE;TZID=Europe/Oslo:20270103T170000',
    'ATTENDEE;CN=Jun;PARTSTAT=ACCEPTED:mailto:jun@example.org',
    'ATTENDEE:mailto:nina@example.org',
    'STATUS:TENTATIVE',
    'URL:https://example.org/',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT1H30M',
    'END:VALARM',
  );
  assertEquals(contentOf(body), {
    title: 'Rehearsal, last one',
    start: at('2026-12-27', '17:00', 'Europe/Oslo'),
    end: at('2026-12-27', '18:00', 'Europe/Oslo'),
    place: 'Cedar Hall',
    details: [
      { name: 'notes', value: 'Bring notes\nand water' },
      {
        name: 'repeats',
        value: 'Every week on Sunday, until 2027-01-31 00:00 UTC',
      },
      {
        name: 'changed-dates',
        value: '2027-01-03 17:00 Europe/Oslo: left out',
      },
      { name: 'reminder', value: '1 hour 30 minutes before the start' },
      { name: 'guests', value: 'Jun (accepted)' },
      { name: 'guests', value: 'nina@example.org' },
      { name: 'status', value: 'Tentative' },
      { name: 'link', value: 'https://example.org/' },
    ],
  });
  assertEquals(timeOf(body)?.date, '2026-12-27');
});

Deno.test('what an entry is', () => {
  const kindIn = (name: string) =>
    kindOf(calendar(`BEGIN:${name}`, 'UID:u', `END:${name}`));
  assertEquals(['VEVENT', 'VTODO', 'VJOURNAL', 'VFREEBUSY'].map(kindIn), [
    'event',
    'task',
    'note',
    null,
  ]);
  assertEquals(kindOf(card('FN:Ada')), 'contact');
  assertEquals(kindOf('nothing that can be read'), null);
});

Deno.test('whole days end on their last day', () => {
  const days = (...lines: string[]) => {
    const { start, end } = contentOf(event(...lines));
    return [start?.date, end?.date, end?.time];
  };
  const start = 'DTSTART;VALUE=DATE:20261224';
  assertEquals(days(start), ['2026-12-24', '2026-12-24', null]);
  const end = 'DTEND;VALUE=DATE:20261227';
  assertEquals(days(start, end), ['2026-12-24', '2026-12-26', null]);
  assertEquals(days(start, 'DURATION:P2D'), ['2026-12-24', '2026-12-25', null]);
  assertEquals(days(start, start.replace('START', 'END')), [
    '2026-12-24',
    '2026-12-24',
    null,
  ]);
});

Deno.test('times: with a length, in UTC, floating, and without an end', () => {
  const both = (...lines: string[]) => {
    const { start, end } = contentOf(event(...lines));
    return [start, end];
  };
  assertEquals(both('DTSTART:20261227T233000Z', 'DURATION:PT1H'), [
    at('2026-12-27', '23:30', 'UTC'),
    at('2026-12-28', '00:30', 'UTC'),
  ]);
  assertEquals(both('DTSTART:20261227T233000'), [
    at('2026-12-27', '23:30', null),
    null,
  ]);
  assertEquals(both('DTSTART:nonsense'), [null, null]);
});

Deno.test('a length counts real hours when the clock changes', () => {
  const end = (start: string, duration: string) =>
    contentOf(event(start, `DURATION:${duration}`)).end?.time;
  const night = 'DTSTART;TZID=America/New_York:20260308T010000';
  assertEquals(end(night, 'PT2H'), '04:00');
  assertEquals(end(night, 'P1D'), '01:00');
  assertEquals(end('DTSTART:20260308T010000', 'PT2H'), '03:00');
  assertEquals(end('DTSTART;TZID=Nowhere:20260308T010000', 'PT2H'), '03:00');
});

Deno.test('a task has a due time, and that is its day', () => {
  const task = calendar(
    'BEGIN:VTODO',
    'UID:u',
    'SUMMARY:Skis',
    'DTSTART;VALUE=DATE:20261220',
    'DUE;VALUE=DATE:20261228',
    'STATUS:NEEDS-ACTION',
    'END:VTODO',
  );
  const { end, details } = contentOf(task);
  assertEquals(end, at('2026-12-28', null, null));
  assertEquals(details, [{ name: 'status', value: 'Needs action' }]);
  assertEquals(timeOf(task)?.date, '2026-12-28');
});

Deno.test('a series is described by itself, and its changed days in one line each', () => {
  const body = calendar(
    'BEGIN:VEVENT',
    'UID:u',
    'SUMMARY:Moved',
    'RECURRENCE-ID:20270110T170000Z',
    'DTSTART:20270110T190000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:u',
    'SUMMARY:Choir',
    'DTSTART:20270103T170000Z',
    'RRULE:FREQ=WEEKLY',
    'END:VEVENT',
  );
  const { title, details } = contentOf(body);
  assertEquals(title, 'Choir');
  assertEquals(details, [
    { name: 'repeats', value: 'Every week' },
    {
      name: 'changed-dates',
      value: '2027-01-10 17:00 UTC: 2027-01-10 19:00 UTC, Moved',
    },
  ]);
});

Deno.test('a contact', () => {
  const body = card(
    'N:Vale;Jun;;;',
    'FN:Jun Vale',
    'ORG:Cedar\\; Hall;Music',
    'item1.EMAIL;TYPE=HOME:jun@example.org',
    'TEL:+47 1234',
    'ADR;TYPE=HOME:;;Lake Road 1;Oslo;;0150;Norway',
    'BDAY:1990-02-03',
    'NOTE:Plays cello',
  );
  assertEquals(contentOf(body), {
    title: 'Jun Vale',
    start: null,
    end: null,
    place: null,
    details: [
      { name: 'email', value: 'jun@example.org' },
      { name: 'phone', value: '+47 1234' },
      { name: 'address', value: 'Lake Road 1, Oslo, 0150, Norway' },
      { name: 'birthday', value: '1990-02-03' },
      { name: 'organization', value: 'Cedar; Hall, Music' },
      { name: 'notes', value: 'Plays cello' },
    ],
  });
  const parts = contentOf(card('FN:J', 'ORG:Acme\\\\;Sales\\;Oslo')).details;
  assertEquals(parts, [{ name: 'organization', value: 'Acme\\, Sales;Oslo' }]);
  assertEquals(contentOf(card('ORG:Cedar Hall')).title, 'Cedar Hall');
  assertEquals(contentOf(card('X-A:1')).title, null);
});

Deno.test('text that cannot be read has no content', () => {
  for (const body of ['', 'BEGIN:VCALENDAR', 'x', calendar()]) {
    assertEquals(contentOf(body).title, null);
    assertEquals(timeOf(body), null);
  }
  assert(hasOtherDifferences(['x', 'y']));
});

Deno.test('other differences are only what is neither shown nor bookkeeping', () => {
  const one = event('SUMMARY:A', 'DTSTAMP:20261201T000000Z', 'SEQUENCE:1');
  const other = event('SUMMARY:B', 'DTSTAMP:20261202T000000Z', 'SEQUENCE:2');
  assert(!hasOtherDifferences([one, other]));
  assert(!hasOtherDifferences([one]));
  assert(hasOtherDifferences([one, event('SUMMARY:A', 'CATEGORIES:Music')]));
  const photo = (data: string) => card('FN:J', `PHOTO;ENCODING=b:${data}`);
  assert(hasOtherDifferences([photo('AAAA'), photo('BBBB')]));
  const day = (text: string) =>
    calendar(
      ...['BEGIN:VEVENT', 'UID:u', 'DTSTART:20270103T170000Z', 'END:VEVENT'],
      ...['BEGIN:VEVENT', 'UID:u', 'RECURRENCE-ID:20270110T170000Z'],
      ...['DTSTART:20270110T170000Z', `DESCRIPTION:${text}`, 'END:VEVENT'],
    );
  assert(hasOtherDifferences([day('a'), day('b')]));
  const late = (trigger: string) =>
    day('a').replace(
      'DESCRIPTION:a\r\n',
      `BEGIN:VALARM\r\nTRIGGER:${trigger}\r\nEND:VALARM\r\n`,
    );
  assert(hasOtherDifferences([late('-PT5M'), late('-PT9M')]));
});

Deno.test('only the bookkeeping of the shared list is left out', () => {
  const differs = (line: string) =>
    hasOtherDifferences([
      event('SUMMARY:A', `${line}:1`),
      event('SUMMARY:A', `${line}:2`),
    ]);
  for (const name of ['X-EVOLUTION-ALARM', 'X-KDE-NOTE', 'X-MOZ-OTHER']) {
    assert(differs(name), name);
  }
  for (const name of ['X-WR-NOTE', 'X-LIC-NOTE']) assert(differs(name), name);
  for (const name of ['DTSTAMP', 'SEQUENCE', 'X-MOZ-GENERATION']) {
    assert(!differs(name), name);
  }
  const kde = (text: string) => card('FN:J', `X-KDE-NOTE:${text}`);
  assert(hasOtherDifferences([kde('a'), kde('b')]));
});

Deno.test('two versions that look the same here and are not say so', () => {
  const phone = (type: string) => card('FN:J', `TEL;TYPE=${type}:1234`);
  assertEquals(contentOf(phone('HOME')), contentOf(phone('CELL')));
  assert(hasOtherDifferences([phone('HOME'), phone('CELL')]));
  assert(!hasOtherDifferences([phone('HOME,FAX'), phone('FAX,HOME')]));
  const alarm = (text: string) =>
    event(
      'SUMMARY:A',
      'BEGIN:VALARM',
      'TRIGGER:-PT5M',
      `DESCRIPTION:${text}`,
      'END:VALARM',
    );
  assert(hasOtherDifferences([alarm('a'), alarm('b')]));
  assert(!hasOtherDifferences([alarm('a'), alarm('a')]));
});

Deno.test('what is hidden counts also when something shown differs', () => {
  const jun = card('FN:Jun', 'TEL;TYPE=HOME:1234');
  assert(hasOtherDifferences([jun, card('FN:J', 'TEL;TYPE=WORK:1234')]));
  assert(!hasOtherDifferences([jun, card('FN:J', 'TEL;TYPE=HOME:1234')]));
  // Another number is a difference that people see.
  assert(!hasOtherDifferences([jun, card('FN:Jun', 'TEL;TYPE=HOME:99')]));
  assert(hasOtherDifferences([card('FN:A', 'N:A;B'), card('FN:B', 'N:B;A')]));
  const meeting = (title: string, ...lines: string[]) =>
    event(`SUMMARY:${title}`, ...lines);
  const guest = (address: string) => `ATTENDEE;CN=Jun:mailto:${address}`;
  assert(hasOtherDifferences([
    meeting('A', guest('a@example.org')),
    meeting('B', guest('b@example.org')),
  ]));
  assert(
    !hasOtherDifferences([
      meeting('A', guest('a@example.org')),
      meeting('B', guest('a@example.org'), 'ATTENDEE;ROLE=CHAIR:mailto:x@y'),
    ]),
  );
  const alarm = (trigger: string, action: string) => [
    'BEGIN:VALARM',
    `TRIGGER:${trigger}`,
    `ACTION:${action}`,
    'END:VALARM',
  ];
  assert(hasOtherDifferences([
    meeting('A', ...alarm('-PT5M', 'DISPLAY')),
    meeting('B', ...alarm('-PT5M', 'AUDIO')),
  ]));
  assert(
    !hasOtherDifferences([
      meeting('A', ...alarm('-PT5M', 'DISPLAY')),
      meeting('A', ...alarm('-PT9M', 'AUDIO')),
    ]),
  );
});

/** A series with these changed days, each with the lines that it has besides its own name. */
const series = (title: string, days: Record<string, string[]>) =>
  [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:a',
    'DTSTART:20260103T090000Z',
    `SUMMARY:${title}`,
    'END:VEVENT',
    ...Object.entries(days).flatMap(([day, lines]) => [
      'BEGIN:VEVENT',
      'UID:a',
      `RECURRENCE-ID:202601${day}T090000Z`,
      ...lines,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n');

Deno.test('what the line of a changed day says is not hidden', () => {
  const start = (hour: string, day = '10') => `DTSTART:202601${day}T${hour}00Z`;
  const day = (...lines: string[]) => series('A', { '10': lines });
  const differ = (one: string[], other: string[]) =>
    hasOtherDifferences([day(...one), day(...other)]);
  assert(!differ([start('1000')], [start('1100')]));
  assert(!differ([start('1000')], [start('0900')]));
  const nine = start('0900');
  assert(!differ([nine, 'SUMMARY:B'], [nine, 'SUMMARY:C']));
  assert(!differ([nine, 'SUMMARY:A'], [nine, 'SUMMARY:C']));
  assert(!differ([nine], [nine, 'SUMMARY:C']));
  // The line reads the same.
  assert(differ([nine], [nine, 'SUMMARY:A']));
  assert(differ([], [nine]));
  assert(differ([start('1000')], ['DTSTART:20260110T100030Z']));
  const language = (one: string) => [nine, `SUMMARY;LANGUAGE=${one}:A`];
  const spoken = (title: string, one: string) =>
    series(title, { '10': [nine, `SUMMARY;LANGUAGE=${one}:${title}`] });
  assert(differ(language('en'), language('fr')));
  assert(hasOtherDifferences([spoken('A', 'en'), spoken('B', 'fr')]));
  assert(!hasOtherDifferences([spoken('A', 'en'), spoken('B', 'en')]));
  // The line says nothing of these.
  assert(differ([start('1000')], [start('1100'), 'DESCRIPTION:B']));
  assert(differ([start('1000')], [start('1000'), 'LOCATION:B']));
  // A day that has the title of the series follows it.
  const named = (title: string) =>
    series(title, { '10': [nine, `SUMMARY:${title}`] });
  assert(!hasOtherDifferences([named('A'), named('B')]));
});

Deno.test('what is hidden belongs to its own changed day', () => {
  const notes = (one: string, two: string) => ({
    '10': [`DESCRIPTION:${one}`],
    '17': [`DESCRIPTION:${two}`],
  });
  const first = series('A', notes('one', 'two'));
  assert(hasOtherDifferences([first, series('B', notes('two', 'one'))]));
  assert(!hasOtherDifferences([first, series('B', notes('one', 'two'))]));
  const [, ten, seventeen] = [...first.matchAll(/BEGIN:VEVENT/g)]
    .map(({ index }) => index);
  const end = first.indexOf('END:VCALENDAR');
  const turned = first.slice(0, ten) + first.slice(seventeen, end) +
    first.slice(ten, seventeen) + first.slice(end);
  assert(!hasOtherDifferences([first, turned]));
  assert(!hasOtherDifferences([first, turned.replace('Y:A', 'Y:B')]));
  const alarm = (text: string) => [
    'BEGIN:VALARM',
    `DESCRIPTION:${text}`,
    'END:VALARM',
  ];
  const alarms = (title: string, one: string, two: string) =>
    series(title, { '10': alarm(one), '17': alarm(two) });
  assert(hasOtherDifferences([alarms('A', 'x', 'y'), alarms('B', 'y', 'x')]));
});

Deno.test('the parts of a name are shown only when they are the title', () => {
  const [jun, nina] = ['N:Vale;Jun;;;', 'N:Vale;Nina;;;'];
  assert(!hasOtherDifferences([card(jun), card(nina)]));
  assert(!hasOtherDifferences([card('FN:', jun), card('FN:', nina)]));
  assert(hasOtherDifferences([card('FN:J', jun), card('FN:J', nina)]));
  assert(hasOtherDifferences([card(jun), card('N:Vale;;Jun;;')]));
  assert(
    hasOtherDifferences([card(jun, 'N:Other'), card(nina, 'N:Another')]),
  );
});

Deno.test('repeat rules in words', () => {
  const words = {
    'FREQ=DAILY': 'Every day',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR;WKST=MO':
      'Every 2 weeks on Monday, Wednesday and Friday',
    'FREQ=MONTHLY;BYDAY=-1FR;COUNT=5':
      'Every month on the last Friday, 5 times',
    'FREQ=MONTHLY;BYMONTHDAY=1,15': 'Every month on day 1 and 15',
    'freq=yearly;until=20301231': 'Every year, until 2030-12-31',
    'FREQ=HOURLY;UNTIL=20270104T090000Z':
      'Every hour, until 2027-01-04 09:00 UTC',
    'FREQ=HOURLY;UNTIL=20270104T170030':
      'Every hour, until 2027-01-04 17:00:30',
    'FREQ=DAILY;UNTIL=soon': 'Every day (UNTIL=SOON)',
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU':
      'Every 2 weeks on Tuesday and Sunday (WKST=SU)',
    'FREQ=WEEKLY;BYDAY=TU;WKST=SU': 'Every week on Tuesday',
    'FREQ=YEARLY;BYWEEKNO=1;WKST=SU': 'Every year (BYWEEKNO=1, WKST=SU)',
    'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2': 'Every month on Monday (BYSETPOS=2)',
    'FREQ=MONTHLY;BYDAY=9MO': 'Every month (BYDAY=9MO)',
    'nonsense': 'nonsense',
  };
  for (const [value, text] of Object.entries(words)) {
    assertEquals(ruleText({ value }), text);
  }
});
