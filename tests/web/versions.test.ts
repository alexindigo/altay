import { assertEquals, assertMatch } from '@std/assert';
import type { Deletion, ItemContent, Version } from '../../src/admin/types.ts';
import {
  competing,
  deletionOf,
  deletionWords,
  differences,
  headlines,
  itemTitle,
  lengthOf,
  refusedEdits,
  seenIds,
  shownVersion,
  summary,
  whyShown,
} from '../../web/src/client/versions.ts';
import { formats, item, NOW, version } from './sample.ts';

const five = version('a', 'shown', '17:00');
const four = version('b', 'competing', '16:00', {
  recordedBy: 'away',
  recordedAt: NOW - 1000,
});
const deleted: Version = { ...five, state: 'shown', content: null };
const old = version('c', 'replaced', '15:00');

const wordsOf = (versions: Version[], by: typeof formats) =>
  headlines(versions, by).map(({ words }) => words);

Deno.test('the shown version and its competitors', () => {
  const both = item([four, five, old]);
  assertEquals(shownVersion(both)?.id, 'a');
  assertEquals(competing(both).map(({ id }) => id), ['a', 'b']);
  assertEquals(seenIds(both), ['b', 'a']);
  assertEquals(competing(item([five, old])), []);
  const late = version('d', 'refused', '18:00');
  assertEquals(refusedEdits(item([five, late, old])), [late]);
  assertEquals(seenIds(item([five, late, old])), ['a']);
  assertEquals(competing(item([five, late])), []);
  assertEquals(shownVersion(item([old])), null);
});

Deno.test('a version is deleted on a day, or once something has happened', () => {
  const day = { deletedAt: NOW, waitsFor: null };
  const server = { deletedAt: null, waitsFor: 'server' } as const;
  const other = { deletedAt: null, waitsFor: 'other-version' } as const;
  assertEquals([day, server, other].map((one) => deletionWords(one, formats)), [
    'Auto-delete: December 26, 2026',
    'Deleted once the public server has it',
    'Deleted once the other version is gone',
  ]);
  const inText = (one: Deletion) => deletionOf('4:00 PM', one, formats);
  assertEquals([day, server, other].map(inText), [
    '4:00 PM on December 26, 2026',
    '4:00 PM once the public server has it',
    '4:00 PM once the other version is gone',
  ]);
});

Deno.test('a title is always there', () => {
  assertEquals(itemTitle(item([five])), 'Rehearsal');
  assertEquals(
    itemTitle({ ...item([five]), title: '  ' }),
    'Event without a title',
  );
  // Its calendar has events as well.
  const task = { ...item([five]), title: null, kind: 'task' as const };
  assertEquals(itemTitle(task), 'Task without a title');
});

Deno.test('the large words are what tells the versions apart', () => {
  assertEquals(wordsOf([five, four], formats), ['5:00 PM', '4:00 PM']);
  const other = version('d', 'competing', '16:00');
  other.content!.start!.date = '2026-12-28';
  assertEquals(wordsOf([five, other], formats), [
    'Dec 27, 5:00 PM',
    'Dec 28, 4:00 PM',
  ]);
  assertEquals(
    wordsOf([deleted, five], formats)[0],
    'Deleted',
  );
  const contact: ItemContent = {
    title: 'Ada',
    start: null,
    end: null,
    place: null,
    details: [],
  };
  assertEquals(wordsOf([{ ...five, content: contact }], formats), ['Ada']);
  const day = {
    ...contact,
    start: { date: '2026-12-27', time: null, zone: null },
  };
  assertEquals(wordsOf([{ ...five, content: day }], formats), ['Dec 27']);
});

Deno.test('how long and where', () => {
  const time = { lead: 'time', when: '5:00 PM' } as const;
  assertEquals(summary(five.content, time), '3 hours / Hall');
  assertEquals(
    summary(five.content, { ...time, lead: 'place' }),
    '5:00 PM / 3 hours',
  );
  assertEquals(
    summary(five.content, { ...time, lead: 'title' }),
    '5:00 PM / 3 hours / Hall',
  );
  const content = five.content!;
  assertEquals(lengthOf({ ...content, end: null }), null);
  assertEquals(
    lengthOf({ ...content, end: { ...content.end!, zone: 'UTC' } }),
    null,
  );
  const days = {
    ...content,
    start: { date: '2026-12-27', time: null, zone: null },
    end: { date: '2026-12-28', time: null, zone: null },
  };
  assertEquals(lengthOf(days), '2 days');
});

Deno.test('only what differs is listed, also what one of them lacks', () => {
  const changed = structuredClone(four);
  changed.content!.title = null;
  changed.content!.details = [
    { name: 'guests', value: 'a' },
    { name: 'guests', value: 'b' },
  ];
  assertEquals(differences([five, four], formats), [[], []]);
  assertEquals(differences([five, changed], formats), [
    [{ label: 'Title', value: 'Rehearsal' }, {
      label: 'Guests',
      value: 'None',
    }],
    [{ label: 'Title', value: 'None' }, { label: 'Guests', value: 'a, b' }],
  ]);
  const open = structuredClone(four);
  open.content!.end = null;
  assertEquals(differences([five, open], formats)[0], [
    { label: 'Ends', value: 'Dec 27, 8:00 PM' },
  ]);
  assertEquals(differences([five, deleted], formats), [
    [],
    [],
  ]);
});

Deno.test('why a version is shown', () => {
  assertMatch(whyShown([five, four], '5:00 PM'), /5:00 PM because Home/);
  assertMatch(
    whyShown([{ ...five, recordedAt: four.recordedAt }, four], 'x'),
    /match/,
  );
  assertEquals(whyShown([five], 'x'), '');
});

Deno.test('another year and another time zone of the end are seen', () => {
  const next = structuredClone(four);
  next.content.start!.date = '2027-12-27';
  next.content.end!.date = '2027-12-27';
  assertEquals(wordsOf([five, next], formats), [
    'Dec 27, 2026, 5:00 PM',
    'Dec 27, 2027, 4:00 PM',
  ]);
  const away = structuredClone(five);
  away.content.end!.zone = 'America/Los_Angeles';
  const further = structuredClone(five);
  further.content.end!.zone = 'America/Denver';
  assertEquals(differences([away, further], formats), [
    [{ label: 'Ends', value: 'Dec 27, 8:00 PM (America/Los_Angeles)' }],
    [{ label: 'Ends', value: 'Dec 27, 8:00 PM (America/Denver)' }],
  ]);
});

/** Another version at the same time. */
function same(change: Partial<ItemContent>): Version {
  const { content, ...rest } = version('s', 'competing', '17:00');
  return { ...rest, content: { ...content, ...change } } as Version;
}

Deno.test('what differs comes first: the time, else the title, else the place', () => {
  const leads = (other: Version) =>
    headlines([five, other], formats).map(({ lead, words, name }) => [
      lead,
      words,
      name,
    ]);
  assertEquals(leads(same({ title: 'Concert' })), [
    ['title', 'Rehearsal', '"Rehearsal"'],
    ['title', 'Concert', '"Concert"'],
  ]);
  assertEquals(leads(same({ place: null })), [
    ['place', 'Hall', '"Hall"'],
    ['place', 'No place', null],
  ]);
  assertEquals(leads(same({ title: ' ', place: 'Park' }))[1], [
    'title',
    'No title',
    null,
  ]);
  const both = structuredClone(four);
  both.content.title = 'Concert';
  assertEquals(leads(both), [
    ['time', '5:00 PM', '5:00 PM'],
    ['time', '4:00 PM', '4:00 PM'],
  ]);
});

Deno.test('a name is only used when it tells the version apart and is short', () => {
  const names = (...versions: Version[]) =>
    headlines(versions, formats).map(({ name }) => name);
  assertEquals(
    names(five, same({ details: [{ name: 'notes', value: 'x' }] })),
    [
      null,
      null,
    ],
  );
  assertEquals(names(five, same({}), four), [null, null, '4:00 PM']);
  assertEquals(names(five, same({ title: 'long '.repeat(20) })), [
    '"Rehearsal"',
    null,
  ]);
});

Deno.test('a version without a date among others says so', () => {
  assertEquals(wordsOf([five, same({ start: null, end: null })], formats), [
    'Dec 27, 5:00 PM',
    'No date',
  ]);
});

Deno.test('what is the headline is not repeated below it', () => {
  const other = same({ title: 'Concert', place: 'Park' });
  assertEquals(differences([five, other], formats), [[], []]);
});
