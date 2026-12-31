import { assertEquals } from '@std/assert';
import type { Entry } from '#altay/contract/revision.ts';
import { newId } from '#altay/crypto/ids.ts';
import { Goal } from '#altay/link/goal.ts';

const [here, there] = [newId(), newId()];
const ours = (seq: number) => `${here}.${seq}`;
const theirs = (seq: number) => `${there}.${seq}`;
const some: Entry[] = [{ at: theirs(1), type: 'started' }];

Deno.test('a visit is done when what was there at its beginning has crossed, whatever has come since', () => {
  const goal = new Goal(ours(5));
  goal.noteTaken(null, { entries: some, head: theirs(9) });
  goal.noteSent(ours(4));
  assertEquals([goal.hasSent, goal.isReached], [false, false]);
  goal.noteSent(ours(5));
  assertEquals([goal.hasSent, goal.isReached], [true, false]);
  // The end moves on, and the goal does not.
  goal.noteTaken(theirs(8), { entries: some, head: theirs(20) });
  assertEquals(goal.isReached, false);
  goal.noteTaken(theirs(9), { entries: some, head: theirs(30) });
  assertEquals(goal.isReached, true);
});

Deno.test('a goal counts by the order of the log, also when a node has begun another run', () => {
  const goal = new Goal(ours(5));
  goal.noteSent(`${newId()}.7`);
  goal.noteTaken(null, { entries: some, head: theirs(9) });
  goal.noteTaken(`${newId()}.11`, { entries: some, head: null });
  assertEquals(goal.isReached, true);
});

Deno.test('where nothing is left there is nothing more to take', () => {
  const goal = new Goal(null);
  goal.noteSent(null);
  assertEquals(goal.isReached, false);
  goal.noteTaken(theirs(3), { entries: [], head: theirs(3) });
  assertEquals(goal.isReached, true);
  // Also when the Facade says something that makes no sense.
  const other = new Goal(null);
  other.noteSent(null);
  other.noteTaken(theirs(3), { entries: [], head: theirs(1000) });
  assertEquals(other.isReached, true);
});
