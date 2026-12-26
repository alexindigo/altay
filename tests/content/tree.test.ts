import { assertEquals, assertThrows } from '@std/assert';
import { ContentError } from '#altay/content/limits.ts';
import { parseTree, readLine } from '#altay/content/lines.ts';
import {
  paramOf,
  propertiesOf,
  propertyOf,
  textOf,
  uidsOf,
  valuesOf,
  writeComponent,
  writeProperty,
} from '#altay/content/tree.ts';
import { card, event } from './text.ts';

Deno.test('properties and parameters are found', () => {
  const found = parseTree(
    card('item1.TEL;TYPE=home,voice:1', 'TEL;TYPE=work:2'),
  );
  const [home, work] = propertiesOf(found, 'tel');
  assertEquals(paramOf(home, 'type'), 'home');
  assertEquals(paramOf(work, 'type'), 'work');
  assertEquals(paramOf(work, 'value'), null);
  assertEquals(propertyOf(found, 'tel'), home);
  assertEquals(propertyOf(found, 'email'), null);
});

Deno.test('text has no escapes', () => {
  assertEquals(
    textOf(readLine('SUMMARY:Tea\\, cake\\; more\\nend\\\\n')),
    'Tea, cake; more\nend\\n',
  );
  assertEquals(textOf(readLine('N:Holm;Mira,Jo;;;')), 'Holm;Mira,Jo;;;');
  assertEquals(textOf(readLine('X-A:C:\\temp')), 'C:\\temp');
});

Deno.test('a blank UID is no UID, and the same one twice is one', () => {
  const uids = (...list: string[]) => uidsOf(parseTree(card(...list)));
  assertEquals(uids('UID:a', 'UID:a'), ['a']);
  assertEquals(uids('UID:a', 'UID:b\\,c'), ['a', 'b,c']);
  assertEquals(uids('UID:', 'UID:  ', 'UID:\\n'), []);
});

Deno.test('values are read by their type, or refused without quoting them', () => {
  assertEquals(
    valuesOf(readLine('EXDATE;TZID=X:20260105T090000,20260106T090000')).length,
    2,
  );
  assertEquals(valuesOf(readLine('RDATE;VALUE=PERIOD:20260105T090000Z/PT1H')), [
    ['2026-01-05T09:00:00Z', 'PT1H'],
  ]);
  const [rule] = valuesOf(readLine('RRULE:freq=weekly;byday=mo'));
  assertEquals((rule as { byday: string }).byday, 'MO');
  for (
    const line of [
      'RRULE:FREQ=SECRET',
      'RRULE:BYDAY',
      'EXDATE;VALUE=a.b:20260105',
    ]
  ) {
    const error = assertThrows(() => valuesOf(readLine(line)), ContentError);
    assertEquals(/SECRET|a\.b/.test(error.message), false);
  }
});

Deno.test('a component is written as it was read, in folded lines', () => {
  const long = `SUMMARY:${'Zo\u00eb \u{1f355} '.repeat(30)}`;
  const text = event(long, 'BEGIN:VALARM', 'TRIGGER:-PT5M', 'END:VALARM');
  const written = writeComponent(parseTree(text)).join('\r\n') + '\r\n';
  assertEquals(written.replaceAll('\r\n ', ''), text);
  const folded = writeProperty(readLine(long)).split('\r\n');
  const bytes = folded.map((line) => new TextEncoder().encode(line).length);
  // ical.js does not count the space at the start of a line.
  assertEquals(folded.length > 3 && Math.max(...bytes) <= 76, true);
});
