import { assertEquals, assertThrows } from '@std/assert';
import { ContentError } from '#altay/content/limits.ts';
import {
  makeProperty,
  parseTree,
  readLine,
  unfold,
} from '#altay/content/lines.ts';
import { card, event, lines } from './text.ts';

Deno.test('folded lines are joined, and empty ones left out', () => {
  const text = 'A:1\r\n 2\r\n\t 3\r\n\r\nB:4\n  5\n';
  assertEquals([...unfold(text)], ['A:12 3', 'B:4 5']);
  assertEquals([...unfold('')], []);
  assertEquals([...unfold(' A:1')], [' A:1']);
});

Deno.test('a line has a group, a name, parameters and a value', () => {
  const line = readLine(
    'Item1.Tel;Type=home,voice;TYPE="cell,text";X-A="a;b:c":+49;1',
  );
  assertEquals([line.group, line.name, line.value], ['item1', 'tel', '+49;1']);
  assertEquals([...line.params], [
    ['type', ['home', 'voice', 'cell', 'text']],
    ['x-a', ['a;b:c']],
  ]);
  assertEquals([...readLine('A;B="1,2",3;C=^n^^^\':').params], [
    ['b', ['1,2', '3']],
    ['c', ['\n^"']],
  ]);
});

Deno.test('lines that are not quite right are read as far as possible', () => {
  assertEquals([...readLine('TEL;HOME;VOICE:1').params], [['type', [
    'HOME',
    'VOICE',
  ]]]);
  const open = readLine('ATTENDEE;CN="Mira:mailto:mira@altay.test');
  assertEquals([open.name, open.value], ['attendee', 'mailto:mira@altay.test']);
  const words = readLine('just some words');
  assertEquals([words.name, words.value], ['just some words', '']);
});

Deno.test('a new line is read back the same', () => {
  const params = new Map([['cn', ['Holm, "Mira"^']], ['type', ['a', 'b']]]);
  const made = makeProperty('attendee', params, 'x:y');
  assertEquals(made.text, `ATTENDEE;CN="Holm, ^'Mira^'^^";TYPE=a,b:x:y`);
  assertEquals(readLine(made.text), made);
});

Deno.test('a tree has names in lowercase', () => {
  const text = event(
    'SUMMARY:Lunch',
    'BEGIN:VALARM',
    'TRIGGER:-PT5M',
    'END:VALARM',
  );
  for (
    const body of [
      text,
      text.replaceAll('\r\n', '\n'),
      `\ufeff${text}`,
      text.replaceAll('BEGIN', 'begin').replace('VEVENT', 'vevent'),
      `\r\n ${text}\r\n\r\n`,
      `${text}more words\r\n`,
    ]
  ) {
    const root = parseTree(body);
    assertEquals([root.name, root.components[0].name], ['vcalendar', 'vevent']);
    assertEquals(root.components[0].properties[1].value, 'Lunch');
    assertEquals(root.components[0].components[0].name, 'valarm');
  }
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
  'two objects': event() + card(),
  'a control character': event('SUMMARY:a\u0000b'),
  'a character XML cannot have': event('SUMMARY:a\uffffb'),
  'half a character': event('SUMMARY:a\ud83cb'),
  'too many parameters': event(`X-A${';A=b'.repeat(1_200_000)}:c`),
  'deep nesting': lines(
    ...Array(5000).fill('BEGIN:VEVENT'),
    ...Array(5000).fill('END:VEVENT'),
  ),
};

for (const [name, text] of Object.entries(BROKEN)) {
  Deno.test(`refused: ${name}`, () => {
    assertThrows(() => parseTree(text), ContentError);
  });
}

Deno.test('parameters are counted for each line, and not in quotes or values', () => {
  const some = ';A=b'.repeat(900);
  const quoted = `X-A;ALTREP="data:text/html${';x'.repeat(2000)}":c`;
  const folded = `X-A;A="${'a;\r\n '.repeat(2000)}":${';'.repeat(2000)}`;
  parseTree(event(`X-A${some}:c`, `X-B${some}:c`, quoted, folded));
});

Deno.test('a parameter can be repeated after a very long list', () => {
  const list = Array(200_000).fill('a').join(',');
  const line = readLine(`TEL;TYPE=${list}${';TYPE=b'.repeat(998)}:1`);
  assertEquals(line.params.get('type')?.length, 200_998);
  assertEquals(line.params.get('type')?.at(-1), 'b');
});
