import { assertEquals } from '@std/assert';
import type {
  ContactFilter,
  ContactPropFilter,
  TextMatch,
} from '#altay/contract/content.ts';
import { content } from '#altay/content/content.ts';
import { card } from './text.ts';

const MIRA = card(
  'UID:mira',
  'FN:Mira Holm',
  'N:Holm;Mira;;;',
  'NICKNAME:Mimi',
  'EMAIL;TYPE=home:mira@home.test',
  'EMAIL;TYPE=work:holm@work.test',
  'item1.TEL;TYPE=cell:+49 30 5550100',
  'item1.X-ABLabel:Boat',
);

function text(value: string, change: Partial<TextMatch> = {}): TextMatch {
  return {
    text: value,
    negate: false,
    collation: 'i;unicode-casemap',
    type: 'contains',
    ...change,
  };
}

function prop(
  name: string,
  change: Partial<ContactPropFilter> = {},
): ContactPropFilter {
  return {
    name,
    test: 'anyof',
    absent: false,
    matches: [],
    params: [],
    ...change,
  };
}

function finds(test: ContactFilter['test'], ...props: ContactPropFilter[]) {
  return content.matchesContact(MIRA, { test, props });
}

Deno.test('a filter without conditions finds every contact', () => {
  assertEquals(finds('anyof'), true);
  assertEquals(finds('allof'), true);
});

Deno.test('a property is defined or not', () => {
  assertEquals(finds('anyof', prop('nickname')), true);
  assertEquals(finds('anyof', prop('PHOTO')), false);
  assertEquals(finds('anyof', prop('PHOTO', { absent: true })), true);
  assertEquals(finds('anyof', prop('FN', { absent: true })), false);
});

Deno.test('anyof and allof for the properties', () => {
  const yes = prop('FN', { matches: [text('mira')] });
  const no = prop('FN', { matches: [text('tom')] });
  assertEquals(finds('anyof', no, yes), true);
  assertEquals(finds('allof', no, yes), false);
  assertEquals(finds('allof', yes, yes), true);
});

Deno.test('anyof and allof for the conditions, on the same property', () => {
  const type = (value: string) => ({
    name: 'TYPE',
    absent: false,
    match: text(value),
  });
  const email = (test: 'anyof' | 'allof', address: string, kind: string) =>
    finds(
      'anyof',
      prop('EMAIL', { test, matches: [text(address)], params: [type(kind)] }),
    );
  assertEquals(email('allof', 'mira@', 'home'), true);
  assertEquals(email('allof', 'mira@', 'work'), false);
  assertEquals(email('anyof', 'mira@', 'work'), true);
  assertEquals(email('anyof', 'tom@', 'cell'), false);
});

Deno.test('a negated match needs the property', () => {
  const not = [text('tom', { negate: true })];
  assertEquals(finds('anyof', prop('FN', { matches: not })), true);
  assertEquals(finds('anyof', prop('NOTE', { matches: not })), false);
});

Deno.test('a name with a group finds only that group', () => {
  assertEquals(finds('anyof', prop('TEL')), true);
  assertEquals(finds('anyof', prop('ITEM1.TEL')), true);
  assertEquals(finds('anyof', prop('item2.TEL')), false);
  assertEquals(finds('anyof', prop('item1.EMAIL')), false);
  assertEquals(
    finds('anyof', prop('X-ABLABEL', { matches: [text('boat')] })),
    true,
  );
});

Deno.test('a contact with habits of vCard 2.1 is found by its text and types', () => {
  const old = card(
    'N;CHARSET=UTF-8:Holm;Mira',
    'TEL;HOME;VOICE:+49 30 5550100',
    'NOTE;ENCODING=QUOTED-PRINTABLE:a=',
    'b',
  ).replace('3.0', '2.1');
  const has = (name: string, change: Partial<ContactPropFilter>) =>
    content.matchesContact(old, { test: 'anyof', props: [prop(name, change)] });
  const type = (value: string) => ({
    params: [{ name: 'TYPE', absent: false, match: text(value) }],
  });
  assertEquals(has('TEL', type('home')), true);
  assertEquals(has('TEL', type('work')), false);
  assertEquals(has('N', { matches: [text('mira')] }), true);
});

Deno.test('text that is not readable matches', () => {
  const props = [prop('FN', { matches: [text('tom')] })];
  assertEquals(content.matchesContact('hello', { test: 'anyof', props }), true);
});
