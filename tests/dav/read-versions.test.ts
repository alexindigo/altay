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
  reads.forget('phone');
  for (const device of ['phone', 'mac']) {
    reads.moved(device, HERE, THERE, '"2"', '"3"');
  }
  assertEquals(reads.refuses('phone', THERE), false);
  assertEquals(reads.refuses('mac', THERE), true);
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
