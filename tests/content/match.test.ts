import { assertEquals } from '@std/assert';
import type { TextMatch } from '#altay/contract/content.ts';
import { readLine } from '#altay/content/lines.ts';
import { matchesParam, matchesText } from '#altay/content/match.ts';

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

Deno.test('parameters', () => {
  const property = readLine(
    'item1.TEL;VALUE=uri;TYPE=home,voice;X-A=1:tel:+49 30 1',
  );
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
  assertEquals(param('VALUE', false, 'uri'), true);
  assertEquals(param('VALUE', false, 'text'), false);
  assertEquals(param('GROUP', false), false);
  assertEquals(param('constructor', false), false);
});
