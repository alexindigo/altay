import { assert, assertEquals } from '@std/assert';
import { BERLIN, lines } from './text.ts';
import { isSameContent } from '#altay/content/same.ts';

const text = (...lines: string[]) => lines.join('\r\n') + '\r\n';

const event = (...lines: string[]) =>
  text(
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    ...lines,
    'END:VEVENT',
    'END:VCALENDAR',
  );

Deno.test('another way of writing is the same content', () => {
  const one = text(
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//One//EN',
    ...BERLIN,
    'BEGIN:VEVENT',
    'UID:u',
    'DTSTAMP:20261226T100000Z',
    'DTSTART;TZID=Europe/Berlin:20270101T100000',
    'SUMMARY:Breakfast with everybody',
    'ATTENDEE;CN=Zoe;PARTSTAT=ACCEPTED:mailto:zoe@example.test',
    'END:VEVENT',
    'END:VCALENDAR',
  );
  const other = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Two//EN',
    'version:2.0',
    'BEGIN:VEVENT',
    'SUMMARY:Breakfast with',
    '  everybody',
    'attendee;partstat=ACCEPTED;cn=Zoe:mailto:zoe@example.test',
    'DTSTART;TZID=Europe/Berlin:20270101T100000',
    'SEQUENCE:4',
    'LAST-MODIFIED:20261226T120000Z',
    'X-MOZ-GENERATION:3',
    'UID:u',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
  assert(isSameContent(one, other));
  assert(isSameContent(other, one));
});

Deno.test('anything that a person wrote or chose is a difference', () => {
  const base = ['UID:u', 'SUMMARY:One', 'DTSTART:20270101T100000Z'];
  const one = event(...base);
  const others = [
    event('UID:u', 'SUMMARY:one', 'DTSTART:20270101T100000Z'),
    event(...base, 'LOCATION:Here'),
    event(...base, 'X-APPLE-TRAVEL-DURATION:PT30M'),
    event(...base, 'SUMMARY:One'),
    event('UID:u', 'SUMMARY:One', 'DTSTART;TZID=Europe/Berlin:20270101T100000'),
    event(...base, 'BEGIN:VALARM', 'TRIGGER:-PT5M', 'END:VALARM'),
  ];
  for (const other of others) assert(!isSameContent(one, other));
});

Deno.test('what belongs to a reminder or a label stays with it', () => {
  const alarm = (action: string, trigger: string) => [
    'BEGIN:VALARM',
    `ACTION:${action}`,
    `TRIGGER:${trigger}`,
    'END:VALARM',
  ];
  const [sound, mail] = ['AUDIO', 'EMAIL'];
  const one = event(...alarm(sound, '-PT5M'), ...alarm(mail, '-PT9M'));
  const turned = event(...alarm(mail, '-PT9M'), ...alarm(sound, '-PT5M'));
  const swapped = event(...alarm(sound, '-PT9M'), ...alarm(mail, '-PT5M'));
  assert(isSameContent(one, turned));
  assert(!isSameContent(one, swapped));

  const card = (a: string, b: string, first: string, second: string) =>
    text(
      'BEGIN:VCARD',
      'FN:Zoe',
      `${a}.TEL:1`,
      `${a}.X-ABLabel:${first}`,
      `${b}.TEL:2`,
      `${b}.X-ABLabel:${second}`,
      'END:VCARD',
    );
  const contact = card('item1', 'item2', 'boat', 'hut');
  assert(isSameContent(contact, card('item4', 'item3', 'boat', 'hut')));
  assert(!isSameContent(contact, card('item1', 'item2', 'hut', 'boat')));
});

Deno.test('text that cannot be read is only the same as itself', () => {
  assert(isSameContent('nonsense', 'nonsense'));
  assert(!isSameContent('nonsense', 'nonsense '));
  assert(!isSameContent('nonsense', event('UID:u')));
});

// Every property and every parameter, changed one at a time

const EVENT = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Example//App 1//EN',
  'CALSCALE:GREGORIAN',
  'METHOD:PUBLISH',
  'X-WR-CALNAME:Family',
  ...BERLIN,
  'BEGIN:VEVENT',
  'UID:one@example.test',
  'DTSTAMP:20261226T100000Z',
  'CREATED:20261201T100000Z',
  'LAST-MODIFIED:20261226T100000Z',
  'SEQUENCE:2',
  'X-MOZ-GENERATION:4',
  'X-MOZ-LASTACK:20261226T100000Z',
  'X-MOZ-SNOOZE-TIME:20261226T100000Z',
  'DTSTART;TZID=Europe/Berlin:20270104T100000',
  'DTEND;TZID=Europe/Berlin:20270104T113000',
  'RRULE:FREQ=WEEKLY;COUNT=60;BYDAY=MO',
  'EXDATE;TZID=Europe/Berlin:20270111T100000',
  'RDATE;TZID=Europe/Berlin;VALUE=DATE-TIME:20270112T100000',
  'SUMMARY;LANGUAGE=en:Choir\\, second half',
  'DESCRIPTION:First line\\nC:\\\\Notes\\; and more ',
  'LOCATION;ALTREP="cid:map":Old school',
  'GEO:52.5;13.4',
  'STATUS:CONFIRMED',
  'TRANSP:OPAQUE',
  'CLASS:PRIVATE',
  'PRIORITY:5',
  'URL:https://example.test/a',
  'CATEGORIES:Music,Friends',
  'COLOR:tomato',
  'COMMENT:Bring water',
  'COMMENT:And a pen',
  'CONTACT:Zoe',
  'RESOURCES:Piano',
  'ATTACH;FMTTYPE=text/plain:https://example.test/notes.txt',
  'ORGANIZER;CN=Zoe:mailto:zoe@example.test',
  'ATTENDEE;CN="Max, A";PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:max@example.test',
  'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-TITLE=School:geo:52.5,13.4',
  'X-EVOLUTION-CALDAV-COLOR:red',
  'X-KDE-KORG-TEXT:Text',
  'X-LIC-ERROR:Text',
  'BEGIN:VALARM',
  'UID:alarm-1',
  'X-WR-ALARMUID:alarm-1',
  'ACKNOWLEDGED:20261226T100000Z',
  'ACTION:DISPLAY',
  'TRIGGER;RELATED=START:-PT15M',
  'DESCRIPTION:Go',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:one@example.test',
  'RECURRENCE-ID;TZID=Europe/Berlin:20270118T100000',
  'DTSTART;TZID=Europe/Berlin:20270118T120000',
  'DURATION:PT1H',
  'SUMMARY:Choir\\, later',
  'END:VEVENT',
  'END:VCALENDAR',
];

const CONTACT = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'PRODID:-//Example//App 1//EN',
  'REV:20261226T100000Z',
  'UID:two',
  'FN:Zoe Example',
  'N;SORT-AS=Example,Zoe:Example;Zoe;Anna;Dr.;',
  'NICKNAME:Z',
  'ORG:School;Music',
  'TITLE:Teacher',
  'BDAY;VALUE=DATE:1990-05-04',
  'ANNIVERSARY:20150607',
  'TEL;TYPE=CELL,VOICE;PREF=1:+49 30 1',
  'TEL;TYPE=HOME:+49 30 2',
  'EMAIL;TYPE=INTERNET:zoe@example.test',
  'item1.ADR;TYPE=HOME:;;Street 1;Berlin;;10115;Germany',
  'item1.X-ABADR:de',
  'item2.URL:https://example.test/boat',
  'item2.X-ABLabel:Boat',
  'club.TEL:+49 30 3',
  'club.NOTE:Only on Mondays',
  'NOTE:Likes\\ntea',
  'PHOTO;ENCODING=b;TYPE=JPEG:QUJD',
  'X-EVOLUTION-SPOUSE:Alice',
  'X-EVOLUTION-MANAGER:Bob',
  'X-KDE-Text:Text',
  'X-SOCIALPROFILE;TYPE=example:https://example.test/zoe',
  'END:VCARD',
];

/** The whole list of what does not count, with the component it is in. */
const DOES_NOT_COUNT = [
  'VCALENDAR PRODID',
  'VEVENT DTSTAMP',
  'VEVENT CREATED',
  'VEVENT LAST-MODIFIED',
  'VEVENT SEQUENCE',
  'VEVENT X-MOZ-GENERATION',
  'VEVENT X-MOZ-LASTACK',
  'VALARM UID',
  'VALARM X-WR-ALARMUID',
  'VALARM ACKNOWLEDGED',
  'VCARD PRODID',
  'VCARD REV',
];

const turnCase = (text: string) => {
  const upper = text.toUpperCase();
  return upper === text ? text.toLowerCase() : upper;
};

/** Another last character of the same kind. */
const changeLast = (text: string) =>
  text.slice(0, -1) + (text.endsWith('1') ? '2' : '1');

/** Ways to change one line, as a person or an app could. */
function changesOf(line: string): string[] {
  const colon = /^(?:[^":]|"[^"]*")*/.exec(line)![0].length;
  const [head, value] = [line.slice(0, colon), line.slice(colon + 1)];
  const [name, ...params] = head.split(/;(?=[A-Z-]+=)/);
  const withParams = (list: string[]) => [name, ...list].join(';');
  const other = [
    `${head}:${changeLast(value)}`,
    `${head}:${value} `,
    `${head}:${turnCase(value)}`,
    `${head}:`,
    `${head};X-NEW=1:${value}`,
    ...params.flatMap((param, i) => {
      const [key, text] = param.split(/=(.*)/);
      return [
        params.with(i, `${key}=${turnCase(text)}`),
        params.with(i, `${key}=x${text.replaceAll('"', '')}`),
        params.toSpliced(i, 1),
      ].map((list) => `${withParams(list)}:${value}`);
    }),
  ];
  return other.filter((one) => one !== line);
}

for (const [what, text] of Object.entries({ EVENT, CONTACT })) {
  Deno.test(`every change of a line counts, except for the list: ${what}`, () => {
    const open: string[] = [];
    const found = new Set<string>();
    text.forEach((line, i) => {
      if (line.startsWith('BEGIN:')) open.push(line.slice(6));
      else if (line.startsWith('END:')) open.pop();
      else if (!open.includes('VTIMEZONE')) {
        const name = `${open.at(-1)} ${/^[^;:]*/.exec(line)![0]}`;
        const others = [
          text.toSpliced(i, 1),
          text.toSpliced(i, 0, line),
          ...changesOf(line).map((other) => text.with(i, other)),
        ];
        for (const other of others) {
          if (isSameContent(lines(...text), lines(...other))) found.add(name);
        }
      }
    });
    const names = DOES_NOT_COUNT.filter((name) =>
      text.some((line) => line.startsWith(name.split(' ')[1]))
    );
    // CALSCALE only says what is meant without it.
    const extra = what === 'EVENT' ? ['VCALENDAR CALSCALE'] : [];
    const expected = names.filter((name) =>
      name.startsWith('VCARD') === (what === 'CONTACT')
    );
    assertEquals([...found].sort(), [...expected, ...extra].sort());
  });
}

Deno.test('only CALSCALE:GREGORIAN is the same as none', () => {
  const [one, none] = [EVENT, EVENT.filter((line) => !/^CALS/.test(line))];
  assert(isSameContent(lines(...one), lines(...none)));
  const other = one.map((line) => line.replace('GREGORIAN', 'HEBREW'));
  assert(!isSameContent(lines(...other), lines(...none)));
});

Deno.test('the order of what is repeated counts, the order of the rest does not', () => {
  const swap = (text: string[], one: string, other: string) => {
    const [i, j] = [one, other].map((start) =>
      text.findIndex((line) => line.startsWith(start))
    );
    return text.with(i, text[j]).with(j, text[i]);
  };
  const same = (text: string[], one: string, other: string) =>
    isSameContent(lines(...text), lines(...swap(text, one, other)));
  assert(!same(EVENT, 'COMMENT:Bring', 'COMMENT:And'));
  assert(!same(CONTACT, 'TEL;TYPE=CELL', 'TEL;TYPE=HOME'));
  assert(same(EVENT, 'SUMMARY', 'LOCATION'));
  assert(same(CONTACT, 'item1.ADR', 'TITLE'));
  assert(!same(CONTACT, 'club.NOTE', 'NOTE'));
  const change = (from: string, to: string) =>
    isSameContent(
      lines(...CONTACT),
      lines(...CONTACT.map((line) => line.replace(from, to))),
    );
  assert(!change('SORT-AS=Example,Zoe', 'SORT-AS=Zoe,Example'));
  assert(change('TYPE=CELL,VOICE;PREF=1', 'PREF=1;TYPE=VOICE;TYPE=CELL'));
});

Deno.test('an escaped backslash is no escape for what comes after it', () => {
  const one = event('DESCRIPTION:C:\\\\Notes');
  assert(!isSameContent(one, event('DESCRIPTION:C:\\\\notes')));
});

Deno.test('a line that is broken counts as it is written', () => {
  const one = event('DESCRIPTION:One', 'Second Line');
  assert(!isSameContent(one, event('DESCRIPTION:One', 'second line')));
});

Deno.test('numbers of groups do not count, but names and members do', () => {
  const same = (change: (line: string) => string) =>
    isSameContent(lines(...CONTACT), lines(...CONTACT.map(change)));
  assert(same((line) => line.replace('item1.', 'item7.')));
  assert(!same((line) => line.replace('club.', 'team.')));
  assert(!same((line) => line.replace('item2.X-AB', 'item1.X-AB')));
  assert(!same((line) => line.replace('item2.X-AB', 'X-AB')));
});

Deno.test('a large group is compared in one go', () => {
  const card = (last: string) =>
    lines(
      'BEGIN:VCARD',
      ...Array.from({ length: 20000 }, (_, i) => `item1.X-A:${i}`),
      `item1.X-A:${last}`,
      'END:VCARD',
    );
  assert(isSameContent(card('x'), card('x').replaceAll('item1', 'item2')));
  assert(!isSameContent(card('x'), card('y')));
});

// Time zones

const zone = (tzid: string, ...parts: string[][]) => [
  'BEGIN:VTIMEZONE',
  `TZID:${tzid}`,
  ...parts.flat(),
  'END:VTIMEZONE',
];

const part = (name: string, from: string, to: string, ...more: string[]) => [
  `BEGIN:${name}`,
  `TZOFFSETFROM:${from}`,
  `TZOFFSETTO:${to}`,
  ...more,
  `END:${name}`,
];

const fixed = (offset: string) =>
  zone('Custom', part('STANDARD', offset, offset, 'DTSTART:19700101T000000'));

const inZone = (definition: string[], ...item: string[]) =>
  lines(
    'BEGIN:VCALENDAR',
    ...definition,
    'BEGIN:VEVENT',
    'UID:u',
    ...item,
    'END:VEVENT',
    'END:VCALENDAR',
  );

const SUMMER = [
  part(
    'STANDARD',
    '+0200',
    '+0100',
    'DTSTART:19701025T030000',
    'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
  ),
  part(
    'DAYLIGHT',
    '+0100',
    '+0200',
    'DTSTART:19700329T020000',
    'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3',
  ),
];

Deno.test('a zone that gives another time is a difference', () => {
  const start = 'DTSTART;TZID=Custom:20270101T100000';
  const one = inZone(fixed('+0100'), start);
  assert(!isSameContent(one, inZone(fixed('+0200'), start)));
  // Nobody can say what it means without the definition.
  assert(!isSameContent(one, inZone([], start)));
  // An end or an extra date counts as much as the start.
  for (const more of ['DTEND', 'EXDATE', 'RDATE', 'X-OTHER']) {
    const item = [
      'DTSTART:20270701T090000Z',
      `${more};TZID=Custom:20270701T120000`,
    ];
    const summer = inZone(zone('Custom', ...SUMMER), ...item);
    assert(!isSameContent(inZone(fixed('+0100'), ...item), summer), more);
    assert(isSameContent(inZone(fixed('+0200'), ...item), summer), more);
  }
  const days = [start, 'DURATION:P180D'];
  const summer = inZone(zone('Custom', ...SUMMER), ...days);
  assert(!isSameContent(inZone(fixed('+0100'), ...days), summer));
});

Deno.test('the same zone in other words is no difference', () => {
  const start = 'DTSTART;TZID=Europe/Berlin:20270104T100000';
  const texts = [
    zone('Europe/Berlin', ...SUMMER),
    zone('Europe/Berlin', ...SUMMER.toReversed()),
    [...zone('Europe/Berlin', ...SUMMER), ...zone('Unused', SUMMER[0])],
    BERLIN,
    [],
  ];
  for (
    const rule of [[], ['RRULE:FREQ=WEEKLY'], ['RRULE:FREQ=DAILY;COUNT=9']]
  ) {
    for (const one of texts) {
      for (const other of texts) {
        const [a, b] = [one, other].map((text) => inZone(text, start, ...rule));
        assert(isSameContent(a, b));
      }
    }
  }
});

Deno.test('of a series every date counts, not only the first one', () => {
  const start = 'DTSTART;TZID=Custom:20270104T100000';
  const [winter, summer] = [fixed('+0100'), zone('Custom', ...SUMMER)];
  const same = (...item: string[]) =>
    isSameContent(inZone(winter, ...item), inZone(summer, ...item));
  assert(same(start));
  assert(!same(start, 'RRULE:FREQ=WEEKLY'));
  assert(!same(start, 'RRULE:FREQ=MONTHLY;UNTIL=20270501T100000Z'));
  assert(same(start, 'RRULE:FREQ=DAILY;UNTIL=20270115T100000Z'));
  // A changed rule of the zone, far from the first date.
  const later = zone(
    'Custom',
    SUMMER[0],
    SUMMER[1].map((line) => line.replace('BYMONTH=3', 'BYMONTH=4')),
  );
  const weekly = [start, 'RRULE:FREQ=WEEKLY'];
  assert(!isSameContent(inZone(summer, ...weekly), inZone(later, ...weekly)));
});

Deno.test('a zone that cannot be compared is a difference, unless its text is the same', () => {
  const zones = [
    zone('Custom', ...SUMMER),
    zone('Custom', ...SUMMER.toReversed()),
    zone('Custom'),
    [...fixed('+0100'), ...fixed('+0200')],
  ];
  const item = [
    'DTSTART;TZID=Custom:20270104T100000',
    'X-OTHER;TZID=Custom:text',
  ];
  zones.forEach((one, i) =>
    zones.forEach((other, j) => {
      const texts = [
        inZone(one, ...item, 'DTSTAMP:20261226T100000Z'),
        inZone(other, ...item, 'DTSTAMP:20261227T100000Z'),
      ];
      assertEquals(isSameContent(texts[0], texts[1]), i === j);
    })
  );
});

Deno.test('a series with times of its own is compared all the same', () => {
  const same = (rule: string, definition: string[]) => {
    const item = ['DTSTART;TZID=Custom:20270104T100000', `RRULE:${rule}`];
    return isSameContent(
      inZone(zone('Custom', ...SUMMER), ...item),
      inZone(definition, ...item),
    );
  };
  for (const rule of ['FREQ=HOURLY', 'FREQ=DAILY;BYHOUR=1,2']) {
    assert(same(rule, zone('Custom', ...SUMMER.toReversed())));
    assert(!same(rule, fixed('+0100')));
  }
});

Deno.test('a zone that is defined twice says nothing for sure', () => {
  const start = 'DTSTART;TZID=Custom:20270104T100000';
  const twice = [...fixed('+0100'), ...fixed('+0200')];
  for (const one of [fixed('+0100'), fixed('+0200')]) {
    assert(!isSameContent(inZone(one, start), inZone(twice, start)));
  }
});

Deno.test('a reminder some days before counts by the clock of its own day', () => {
  // Clocks change on 28 March, between the reminder and the event.
  const item = (trigger: string) => [
    'DTSTART;TZID=Custom:20270329T100000',
    'BEGIN:VALARM',
    `TRIGGER:${trigger}`,
    'END:VALARM',
  ];
  const same = (trigger: string) =>
    isSameContent(
      inZone(fixed('+0200'), ...item(trigger)),
      inZone(zone('Custom', ...SUMMER), ...item(trigger)),
    );
  for (const trigger of ['-P2D', '-P1W', '-P1DT30M']) {
    assert(!same(trigger), trigger);
  }
  // Also when only the last of several reminders is on another day.
  assert(!same('-PT1H\r\nREPEAT:9\r\nDURATION:-P1D'));
});

Deno.test('an extra date that lasts some days counts until its end', () => {
  const item = [
    'DTSTART:20270320T090000Z',
    'RDATE;TZID=Custom;VALUE=PERIOD:20270326T100000/P3D',
  ];
  const summer = inZone(zone('Custom', ...SUMMER), ...item);
  assert(!isSameContent(inZone(fixed('+0100'), ...item), summer));
  // Its length can also be that of the whole event.
  const other = [
    'DTSTART;TZID=Custom:20270101T120000',
    'DURATION:P3D',
    'RDATE;TZID=Custom:20270326T120000',
  ];
  const definitions = [fixed('+0100'), zone('Custom', ...SUMMER)];
  const [a, b] = definitions.map((one) => inZone(one, ...other));
  assert(!isSameContent(a, b));
});
