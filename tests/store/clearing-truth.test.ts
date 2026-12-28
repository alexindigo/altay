// The checks of the random histories must not excuse what they do not explain.
import { assertEquals, assertRejects } from '@std/assert';
import { newId } from '#altay/crypto/ids.ts';
import { requireSameWithThem } from './clearing-truth.ts';
import { type Known, newWorld, type World } from './clearing-world.ts';
import { linkedNames } from './linked-names.ts';
import { Random } from './random.ts';
import { Clock, newEntry, newPhone, TestNode } from './setup.ts';

Deno.test('names are linked by the same event, also through others', () => {
  const all = [
    { name: 'a', uidTag: 'u' },
    { name: 'b', uidTag: 'u' },
    { name: 'b', uidTag: 'v' },
    { name: 'c', uidTag: 'v' },
    { name: 'd', uidTag: null },
    { name: 'e', uidTag: null },
  ];
  assertEquals([...linkedNames('a', all)].sort(), ['a', 'b', 'c']);
  assertEquals([...linkedNames('d', all)], ['d']);
  assertEquals([...linkedNames('nothing', all)], ['nothing']);
});

/** A node without any version, and two that are said to be deleted conflicts, under two names. */
async function withLost(work: (world: World) => Promise<void>): Promise<void> {
  const clock = new Clock();
  await using home = new TestNode({ clock });
  const entry = newEntry('work');
  const phone = await newPhone([entry]);
  const world = newWorld(
    { nodes: { home }, clock, phone, entry },
    new Random(1),
    new Map(),
  );
  const add = (object: string, rev: string, replaces: string[] = []) =>
    world.known.set(
      rev,
      {
        object,
        rev,
        replaces,
        kind: 'item',
        time: 1,
        uidTag: null,
        mark: `mark of ${rev}`,
        gone: null,
      } as Partial<Known> as Known,
    );
  for (const object of ['a', 'b']) {
    const [lost, winner] = [`lost ${object}`, `winner ${object}`];
    add(object, lost);
    add(object, winner);
    world.deleted.set(lost, { winners: new Set([winner]), others: new Set() });
  }
  // Somebody who did not know the lost version went on with what had won.
  add('a', newId(), ['mark of winner a']);
  await work(world);
}

Deno.test('an edit of one event does not explain what happened to another', async () => {
  await withLost(async (world) => {
    await assertRejects(
      () => requireSameWithThem(world, 'home'),
      Error,
      'something else',
    );
    world.known.set(
      'later b',
      {
        ...world.known.get('winner b')!,
        rev: 'later b',
        mark: 'mark of later b',
        replaces: ['mark of winner b'],
      },
    );
    await requireSameWithThem(world, 'home');
  });
});
