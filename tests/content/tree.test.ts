import { assertEquals, assertThrows } from '@std/assert';
import { ContentError } from '#altay/content/limits.ts';
import {
  paramOf,
  parseTree,
  propertiesOf,
  type Property,
  propertyOf,
  uidsOf,
  writeComponent,
  writeProperty,
} from '#altay/content/tree.ts';
import { card, event, lines } from './text.ts';

Deno.test('a tree has names in lowercase, and folded lines are joined', () => {
  const text = event(
    'SUMMARY:Lunch with ',
    ' Zo\u00eb \u{1f355}',
    'DESCRIPTION:a\\, b',
    '\t and c',
  );
  for (const body of [text, text.replaceAll('\r\n', '\n'), `\ufeff${text}`]) {
    const [found] = parseTree(body)[2];
    assertEquals(found[0], 'vevent');
    assertEquals(
      propertyOf(found, 'summary')?.[3],
      'Lunch with Zo\u00eb \u{1f355}',
    );
    assertEquals(propertyOf(found, 'description')?.[3], 'a, b and c');
  }
});

Deno.test('properties and parameters are found', () => {
  const found = parseTree(card(
    'item1.TEL;TYPE=home,voice:+49 30 1',
    'TEL;TYPE=work:+49 30 2',
  ));
  const [home, work] = propertiesOf(found, 'tel');
  assertEquals(paramOf(home, 'type'), 'home');
  assertEquals(paramOf(home, 'group'), 'item1');
  assertEquals(paramOf(work, 'type'), 'work');
  assertEquals(paramOf(work, 'toString'), null);
  assertEquals(propertyOf(found, 'email'), null);
});

Deno.test('a blank UID is no UID, and the same one twice is one', () => {
  const uids = (...list: string[]) => uidsOf(parseTree(card(...list)));
  assertEquals(uids('UID:a', 'UID:a'), ['a']);
  assertEquals(uids('UID:a', 'UID:b'), ['a', 'b']);
  assertEquals(uids('UID:', 'UID:  ', 'UID:\\n'), []);
});

const BROKEN = {
  empty: '',
  'no object': 'hello',
  'only blank lines': '\r\n\r\n',
  'a missing END': 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n',
  'an END too many': event() + 'END:VCALENDAR\r\n',
  'a wrong END': lines(
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'END:VTODO',
    'END:VCALENDAR',
  ),
  'two objects': event() + event(),
  'text after the end': event() + 'SUMMARY:x\r\n',
  'text before the start': 'SUMMARY:x\r\n' + event(),
  'a line without a colon': event('SUMMARY'),
  'a quote that is not closed': event(
    'ATTENDEE;CN="Mira:mailto:mira@altay.test',
  ),
  'a control character': event('SUMMARY:a\u0000b'),
  'a character XML cannot have': event('SUMMARY:a\uffffb'),
  'a broken rule': event('RRULE:FREQ=SOMETIMES'),
  'a rule without values': event('RRULE:BYDAY'),
  'too many parameters': event(`X-A${';A=b'.repeat(1_200_000)}:c`),
  'deep nesting': lines(
    ...Array(5000).fill('BEGIN:VEVENT'),
    ...Array(5000).fill('END:VEVENT'),
  ),
};

for (const [name, text] of Object.entries(BROKEN)) {
  Deno.test(`not readable: ${name}`, () => {
    assertThrows(() => parseTree(text), ContentError);
  });
}

Deno.test('parameters are counted for each line, and not in quotes or values', () => {
  const some = ';A=b'.repeat(900);
  const quoted = `X-A;ALTREP="data:text/html${';x'.repeat(2000)}":c`;
  const folded = `X-A;A="${'a;\r\n '.repeat(2000)}":${';'.repeat(2000)}`;
  parseTree(event(`X-A${some}:c`, `X-B${some}:c`, quoted, folded));
});

Deno.test('text is written as ical.js reads it, or refused', () => {
  const summary: Property = ['summary', {}, 'text', 'a, b'.repeat(30)];
  const whole = `SUMMARY:${'a\\, b'.repeat(30)}`;
  assertEquals(writeProperty(summary, 'icalendar', true), whole);
  const folded = writeProperty(summary, 'icalendar', false);
  assertEquals(folded.includes('\r\n '), true);
  assertEquals(folded.replaceAll('\r\n ', ''), whole);
  assertEquals(
    writeComponent(['vevent', [['uid', {}, 'text', 'a']], []]),
    'BEGIN:VEVENT\r\nUID:a\r\nEND:VEVENT',
  );
  const wrong: Property = ['summary', {}, 'text', 5];
  assertThrows(() => writeProperty(wrong, 'icalendar', true), ContentError);
  assertThrows(() => writeComponent(['vevent', [wrong], []]), ContentError);
});

Deno.test('an error does not quote the text', () => {
  const error = assertThrows(() => parseTree(event('private words')));
  assertEquals((error as Error).message.includes('private'), false);
});
