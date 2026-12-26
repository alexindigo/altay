import { assertEquals, assertThrows } from '@std/assert';
import ICAL from 'ical.js';
import { at as wall } from './text.ts';
import { Budget, ContentError, Undecided } from '#altay/content/limits.ts';
import { readRule } from '#altay/content/rule.ts';
import { ruleStarts, type Window } from '#altay/content/rule-dates.ts';
import examples from '../fixtures/content/rfc5545-rules.json' with {
  type: 'json',
};

const ALWAYS: Window = { from: -Infinity, to: Infinity };

function show(time: number): string {
  return new Date(time).toISOString().slice(0, 19).replaceAll(/[-:]/g, '');
}

function parseRule(text: string) {
  return readRule(ICAL.parse.property(`RRULE:${text}`)[3]);
}

function starts(
  start: string,
  text: string,
  most: number,
  window = ALWAYS,
): string[] {
  const rule = parseRule(text);
  const until = /UNTIL=(\w+)/.exec(text);
  const last = until ? wall(until[1]) : Infinity;
  const found: string[] = [];
  const all = ruleStarts(rule, wall(start), false, window, new Budget());
  for (const time of all) {
    if (time > last || found.length === most) break;
    found.push(show(time));
  }
  return found;
}

for (const example of examples) {
  Deno.test(`rule of RFC 5545: ${example.name}`, () => {
    // The start counts as an instance, also when the rule does not give it ("Friday the 13th").
    const isExtra = example.dates[0] !== example.start;
    const expected = isExtra
      ? [example.start, ...example.dates]
      : example.dates;
    const most = expected.length + (example.ends ? 5 : 0);
    assertEquals(starts(example.start, example.rule, most), expected);
  });
}

Deno.test('BYWEEKNO without a day uses the weekday of the start', () => {
  assertEquals(
    starts('19970512T090000', 'FREQ=YEARLY;BYWEEKNO=20', 3),
    ['19970512T090000', '19980511T090000', '19990517T090000'],
  );
});

Deno.test('a time before 1970 keeps its minute', () => {
  assertEquals(
    starts('19691231T233000', 'FREQ=HOURLY;BYHOUR=23', 3),
    ['19691231T233000', '19700101T233000', '19700102T233000'],
  );
});

Deno.test('BYSETPOS works for each frequency', () => {
  assertEquals(
    starts('20260105T090000', 'FREQ=WEEKLY;BYDAY=MO,WE,FR;BYSETPOS=-1', 3),
    ['20260105T090000', '20260109T090000', '20260116T090000'],
  );
  assertEquals(
    starts('20260101T090000', 'FREQ=DAILY;BYHOUR=9,12,18;BYSETPOS=2', 3),
    ['20260101T090000', '20260101T120000', '20260102T120000'],
  );
  assertEquals(
    starts('20260101T090000', 'FREQ=YEARLY;BYDAY=MO;BYSETPOS=1,-1', 4),
    [
      '20260101T090000',
      '20260105T090000',
      '20261228T090000',
      '20270104T090000',
    ],
  );
});

Deno.test('February 29 only comes in leap years', () => {
  assertEquals(
    starts('20240229T090000', 'FREQ=YEARLY', 3),
    ['20240229T090000', '20280229T090000', '20320229T090000'],
  );
});

Deno.test('a window skips earlier dates but not the rhythm of the rule', () => {
  const window = { from: wall('20300101T000000'), to: wall('20300201T000000') };
  for (
    const text of [
      'FREQ=DAILY;INTERVAL=3',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU',
      'FREQ=MONTHLY;INTERVAL=5;BYMONTHDAY=-1',
      'FREQ=YEARLY;INTERVAL=2;BYDAY=2TU',
      'FREQ=HOURLY;INTERVAL=7',
      'FREQ=MINUTELY;INTERVAL=50;BYHOUR=9',
    ]
  ) {
    const inWindow = (list: string[]) =>
      list.slice(1).filter((time) =>
        time >= show(window.from) && time <= show(window.to)
      );
    const all = starts('20260106T090000', text, 100_000, {
      from: -Infinity,
      to: window.to,
    });
    const some = starts('20260106T090000', text, 100_000, window);
    assertEquals(inWindow(some), inWindow(all), text);
  }
});

Deno.test('times in a rule are ignored for a start without time', () => {
  const rule = parseRule('FREQ=DAILY;BYHOUR=9,10;COUNT=3');
  const found = ruleStarts(
    rule,
    wall('20260101T000000'),
    true,
    ALWAYS,
    new Budget(),
  );
  assertEquals([...found].map(show), [
    '20260101T000000',
    '20260102T000000',
    '20260103T000000',
  ]);
});

for (
  const text of [
    'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=SECONDLY;BYMONTH=2;BYMONTHDAY=30',
    'FREQ=SECONDLY;BYMONTHDAY=1;BYSECOND=1;BYSETPOS=2',
    'FREQ=MINUTELY;BYSETPOS=300',
  ]
) {
  Deno.test(`a rule without dates ends: ${text}`, () => {
    assertThrows(() => starts('20260101T090000', text, 5), Undecided);
  });
}

Deno.test('a rule that no year fulfils ends at the last year', () => {
  assertEquals(
    starts('20260101T090000', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', 5),
    ['20260101T090000'],
  );
});

Deno.test('a huge interval ends', () => {
  for (
    const frequency of ['YEARLY', 'MONTHLY', 'WEEKLY', 'DAILY', 'SECONDLY']
  ) {
    assertEquals(
      starts(
        '20260101T090000',
        `FREQ=${frequency};INTERVAL=999999999999999`,
        5,
      ),
      ['20260101T090000'],
    );
  }
});

Deno.test('another calendar system is not guessed', () => {
  assertThrows(() => parseRule('RSCALE=CHINESE;FREQ=YEARLY'), ContentError);
  parseRule('RSCALE=GREGORIAN;SKIP=OMIT;FREQ=YEARLY');
});

Deno.test('a rule needs a frequency', () => {
  assertThrows(() => parseRule('INTERVAL=2'), ContentError);
});
