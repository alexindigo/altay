import { assertEquals } from '@std/assert';
import type { TextMatch } from '#altay/contract/content.ts';
import { matchesParam, matchesText, valueText } from '#altay/content/match.ts';
import { parseTree, propertyOf } from '#altay/content/tree.ts';
import { card, event } from './text.ts';

function match(text: string, change: Partial<TextMatch> = {}): TextMatch {
  return {
    text,
    negate: false,
    collation: 'i;ascii-casemap',
    type: 'contains',
    ...change,
  };
}

Deno.test('the kinds of comparison', () => {
  const values = ['Garden party'];
  const results = (text: string) =>
    (['equals', 'contains', 'starts-with', 'ends-with'] as const)
      .map((type) => matchesText(match(text, { type }), values));
  assertEquals(results('garden PARTY'), [true, true, true, true]);
  assertEquals(results('garden'), [false, true, true, false]);
  assertEquals(results('party'), [false, true, false, true]);
  assertEquals(results('den pa'), [false, true, false, false]);
  assertEquals(results('tennis'), [false, false, false, false]);
});

Deno.test('the collations differ in which letters are the same', () => {
  const same = (collation: TextMatch['collation'], a: string, b: string) =>
    matchesText(match(a, { collation, type: 'equals' }), [b]);
  assertEquals(same('i;octet', 'Mira', 'mira'), false);
  assertEquals(same('i;octet', 'mira', 'mira'), true);
  assertEquals(same('i;ascii-casemap', 'MIRA', 'mira'), true);
  assertEquals(same('i;ascii-casemap', 'ZO\u00cb', 'zo\u00eb'), false);
  assertEquals(same('i;unicode-casemap', 'ZO\u00cb', 'zo\u00eb'), true);
  // One character, or a letter with a separate accent.
  assertEquals(same('i;unicode-casemap', 'zoe\u0308', 'ZO\u00cb'), true);
  assertEquals(same('i;unicode-casemap', 'stra\u00dfe', 'STRA\u00dfE'), true);
  assertEquals(same('i;unicode-casemap', '\u0434', '\u0414'), true);
});

Deno.test('a negated match needs that no value matches', () => {
  assertEquals(matchesText(match('a', { negate: true }), ['b', 'c']), true);
  assertEquals(matchesText(match('a', { negate: true }), ['b', 'a']), false);
});

Deno.test('values are compared as they are written, without escapes', () => {
  const inEvent = (line: string) => {
    const [found] = parseTree(event(line))[2];
    return valueText(
      propertyOf(found, line.split(/[:;]/)[0].toLowerCase())!,
      'icalendar',
    );
  };
  assertEquals(inEvent('SUMMARY:Tea\\, cake\\; more\\n'), 'Tea, cake; more\n');
  assertEquals(inEvent('CATEGORIES:garden,family'), 'garden,family');
  assertEquals(
    inEvent('DTSTART;TZID=Europe/Berlin:20260105T090000'),
    '20260105T090000',
  );
  assertEquals(
    inEvent('RRULE:FREQ=WEEKLY;BYDAY=MO,TU'),
    'FREQ=WEEKLY;BYDAY=MO,TU',
  );
  assertEquals(inEvent('GEO:52.5;13.4'), '52.5;13.4');
  assertEquals(inEvent('PRIORITY:5'), '5');
  assertEquals(inEvent('X-MOOD:good, really'), 'good, really');

  const inCard = (line: string) => {
    const found = parseTree(card(line));
    return valueText(
      propertyOf(found, line.split(/[:;]/)[0].toLowerCase())!,
      'vcard',
    );
  };
  assertEquals(inCard('N:Holm;Mira,Jo;;;'), 'Holm;Mira,Jo;;;');
  assertEquals(inCard('BDAY:19850412'), '19850412');
  assertEquals(inCard('BDAY;VALUE=date:1985-04-12'), '19850412');
  assertEquals(inCard('TEL;TYPE=home:+49 30 1'), '+49 30 1');
});

Deno.test('parameters', () => {
  const property = propertyOf(
    parseTree(card('item1.TEL;TYPE=home,voice;X-A=1:+49 30 1')),
    'tel',
  )!;
  const param = (
    name: string,
    absent: boolean,
    text?: string,
    negate = false,
  ) =>
    matchesParam(
      { name, absent, match: text ? match(text, { negate }) : null },
      property,
    );
  assertEquals(param('type', false), true);
  assertEquals(param('TYPE', false, 'VOICE'), true);
  assertEquals(param('TYPE', false, 'work'), false);
  assertEquals(param('TYPE', false, 'work', true), true);
  assertEquals(param('TYPE', true), false);
  assertEquals(param('PREF', true), true);
  assertEquals(param('PREF', false), false);
  assertEquals(param('PREF', false, 'x', true), false);
  assertEquals(param('GROUP', false), false);
  assertEquals(param('constructor', false), false);
});
