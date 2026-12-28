import { assertEquals } from '@std/assert';
import { ReadVersions } from '#altay/dav/read-versions.ts';

const HERE = { path: 'work', name: 'a.ics' };
const THERE = { path: 'club', name: 'a.ics' };

Deno.test('a device that moved a version it never read is stopped once', () => {
  const reads = new ReadVersions();
  reads.note('phone', HERE, '"1"');
  reads.note('mac', HERE, '"2"');
  assertEquals(reads.refuses('phone', HERE), false);
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  assertEquals(reads.refuses('mac', THERE), false);
  assertEquals(reads.refuses('phone', THERE), true);
  assertEquals(reads.refuses('phone', THERE), false);
});

Deno.test('what it still has not read counts for the next move too', () => {
  const reads = new ReadVersions();
  reads.note('phone', HERE, '"1"');
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  reads.moved('phone', THERE, HERE, '"3"', '"4"');
  assertEquals(reads.refuses('phone', HERE), true);
});

Deno.test('a move without a change by others keeps what the device knows', () => {
  const reads = new ReadVersions();
  reads.note('phone', HERE, '"1"');
  reads.moved('phone', HERE, THERE, '"1"', '"2"');
  assertEquals(reads.refuses('phone', THERE), false);
  // Now somebody changes it there, and the phone moves it back.
  reads.moved('phone', THERE, HERE, '"3"', '"4"');
  assertEquals(reads.refuses('phone', HERE), true);
});

Deno.test('what is not known is not refused', () => {
  const reads = new ReadVersions();
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  assertEquals(reads.refuses('phone', THERE), false);
  reads.note('phone', HERE, '"1"');
  reads.note('mac', HERE, '"1"');
  reads.forget('phone', HERE.path);
  for (const device of ['phone', 'mac']) {
    reads.moved(device, HERE, THERE, '"2"', '"3"');
  }
  assertEquals(reads.refuses('phone', THERE), false);
  assertEquals(reads.refuses('mac', THERE), true);
});

Deno.test('a device cannot have read what another one wrote since the start', () => {
  const reads = new ReadVersions();
  reads.wrote('mac', HERE, '"2"');
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  assertEquals(reads.refuses('mac', THERE), false);
  assertEquals(reads.refuses('phone', THERE), true);
  assertEquals(reads.refuses('phone', THERE), false);
  // It insists, and is then the one who wrote it.
  reads.wrote('phone', THERE, '"4"');
  reads.moved('phone', THERE, HERE, '"4"', '"5"');
  assertEquals(reads.refuses('phone', HERE), false);
});

Deno.test('a version keeps its writer when somebody moves it', () => {
  const reads = new ReadVersions();
  reads.wrote('mac', HERE, '"2"');
  reads.note('phone', HERE, '"2"');
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  assertEquals(reads.refuses('phone', THERE), false);
  for (
    const [device, expected] of [['mac', false], ['tablet', true]] as const
  ) {
    const again = new ReadVersions();
    again.wrote('mac', HERE, '"2"');
    again.moved('phone', HERE, THERE, '"2"', '"3"');
    again.moved(device, THERE, HERE, '"3"', '"4"');
    assertEquals(again.refuses(device, HERE), expected);
  }
});

Deno.test('a version that came from elsewhere has no known writer', () => {
  const reads = new ReadVersions();
  reads.wrote('mac', HERE, '"2"');
  reads.moved('phone', HERE, THERE, '"5"', '"6"');
  assertEquals(reads.refuses('phone', THERE), false);
  // Not at the new place either.
  reads.moved('tablet', THERE, HERE, '"6"', '"7"');
  assertEquals(reads.refuses('tablet', HERE), false);
});

Deno.test('a refused token clears what was read, but not who wrote it', () => {
  const reads = new ReadVersions();
  reads.wrote('mac', HERE, '"2"');
  reads.note('phone', HERE, '"2"');
  reads.forget('phone', HERE.path);
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  assertEquals(reads.refuses('phone', THERE), true);
});

Deno.test('a refused token clears only what was read in that collection', () => {
  const other = { path: 'garden', name: 'b.ics' };
  for (
    const [path, refusals] of [
      [HERE.path, [true, false]],
      [other.path, [false, true]],
    ] as const
  ) {
    const reads = new ReadVersions();
    for (const place of [HERE, other]) {
      reads.wrote('mac', place, '"2"');
      reads.note('phone', place, '"2"');
    }
    reads.forget('phone', path);
    const found = [HERE, other].map((place) => {
      const goal = { ...place, path: 'club' };
      reads.moved('phone', place, goal, '"2"', '"3"');
      return reads.refuses('phone', goal);
    });
    assertEquals(found, [...refusals]);
  }
});

Deno.test('a device of which something was dropped is not refused for what is not known', () => {
  const reads = new ReadVersions(2);
  const other = { path: 'work', name: 'b.ics' };
  reads.note('phone', HERE, '"1"');
  reads.note('phone', other, '"1"');
  // This is a third entry, so the first one of the phone goes.
  reads.wrote('mac', HERE, '"2"');
  reads.moved('phone', HERE, THERE, '"2"', '"3"');
  assertEquals(reads.refuses('phone', THERE), false);
  // Nothing was dropped about the tablet.
  reads.moved('tablet', THERE, HERE, '"3"', '"4"');
  assertEquals(reads.refuses('tablet', HERE), true);
});

Deno.test('the memory has a limit, and what was not used for long goes first', () => {
  const reads = new ReadVersions(2);
  const names = ['a', 'b', 'c'].map((name) => ({ path: 'work', name }));
  for (const place of names) reads.note('phone', place, '"1"');
  const refused = names.map((place) => {
    const goal = { ...place, path: 'club' };
    reads.moved('phone', place, goal, '"2"', '"3"');
    return reads.refuses('phone', goal);
  });
  assertEquals(refused, [false, true, true]);
});

Deno.test('the ETag from before a move stands for the one after it', () => {
  const reads = new ReadVersions();
  reads.note('kde', HERE, '"1"');
  reads.moved('kde', HERE, THERE, '"1"', '"2"');
  assertEquals(reads.sinceMove('kde', THERE, ['"1"', '"x"']), ['"2"', '"x"']);
  assertEquals(reads.sinceMove('mac', THERE, ['"1"']), ['"1"']);
  assertEquals(reads.sinceMove('kde', HERE, ['"1"']), ['"1"']);
  // Also when the version is from before the start, so that nobody knows who has read it.
  const later = new ReadVersions();
  later.moved('kde', HERE, THERE, '"1"', '"2"');
  assertEquals(later.sinceMove('kde', THERE, ['"1"']), ['"2"']);
});

Deno.test('it does not when the device had not read what it moved', () => {
  const reads = new ReadVersions();
  reads.note('kde', HERE, '"1"');
  reads.moved('kde', HERE, THERE, '"2"', '"3"');
  const written = new ReadVersions();
  written.wrote('mac', HERE, '"2"');
  written.moved('kde', HERE, THERE, '"2"', '"3"');
  for (const known of [reads, written]) {
    for (const tag of ['"1"', '"2"']) {
      assertEquals(known.sinceMove('kde', THERE, [tag]), [tag]);
    }
  }
});

Deno.test('it goes along with the next move, unless somebody changed the item', () => {
  for (const [shown, expected] of [['"2"', '"9"'], ['"5"', '"1"']]) {
    const reads = new ReadVersions();
    reads.moved('kde', HERE, THERE, '"1"', '"2"');
    reads.moved('kde', THERE, HERE, shown, '"9"');
    assertEquals(reads.sinceMove('kde', HERE, ['"1"']), [expected]);
    assertEquals(reads.sinceMove('kde', THERE, ['"1"']), ['"1"']);
  }
});

Deno.test('what is known about moves has a limit too', () => {
  const reads = new ReadVersions(100, 2);
  const names = ['a', 'b', 'c'].map((name) => ({ path: 'work', name }));
  for (const place of names) {
    reads.moved('kde', place, { ...place, path: 'club' }, '"1"', '"2"');
  }
  assertEquals(
    names.map((place) =>
      reads.sinceMove('kde', { ...place, path: 'club' }, ['"1"'])[0]
    ),
    ['"1"', '"2"', '"2"'],
  );
  // Back and forth, without ever asking for the ETag.
  const often = new ReadVersions();
  for (let at = 0; at < 100; at++) {
    const [from, to] = at % 2 === 0 ? [HERE, THERE] : [THERE, HERE];
    often.moved('kde', from, to, `"${at}"`, `"${at + 1}"`);
  }
  assertEquals(often.sinceMove('kde', HERE, ['"99"', '"0"']), [
    '"100"',
    '"0"',
  ]);
});
