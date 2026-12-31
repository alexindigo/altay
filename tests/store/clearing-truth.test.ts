// The checks of the random histories must not excuse what they do not explain.
import { assertEquals, assertRejects } from '@std/assert';
import { parseEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import { clean } from '#altay/store/clean.ts';
import { requireSameWithThem } from './clearing-truth.ts';
import {
  backUp,
  choiceAt,
  clearOld,
  deleting,
  type Known,
  newWorld,
  notice,
  phoneAt,
  restore,
  withEarlier,
  type World,
} from './clearing-world.ts';
import { linkedNames } from './linked-names.ts';
import { Random } from './random.ts';
import {
  addToHome,
  Clock,
  DAY,
  etagOf,
  event,
  forge,
  newEntry,
  newPhone,
  TestNode,
} from './setup.ts';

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

Deno.test('an edit that expired after the backup explains nothing once that is put back', async () => {
  const clock = new Clock();
  await using home = new TestNode({ clock });
  const entry = newEntry('work');
  const phone = await newPhone([entry]);
  await addToHome(home, [entry], [phone]);
  const parts = { nodes: { home }, clock, phone, entry };
  const world = newWorld(parts, new Random(1), new Map());
  const { calendar } = await phoneAt(world, 'home');
  const { rev } = parseEtag(etagOf(await calendar.put('x', event('u'), {})))!;
  await calendar.put('y', event('v'), {});
  await forge(home, entry, 'y', event('w'), [await markOf(rev)]); // hides `x`
  await backUp(world, 'home');
  await calendar.remove('y', {}); // knows all of it
  await notice(world);
  clock.tick(181 * DAY);
  await clean(home.store);
  await notice(world);
  assertEquals((await home.held()).length, 1);
  await restore(world, 'home');
  await deleting(world, 0, () => clearOld(world, 0));
  assertEquals(world.deleted.size, 1);
  // `x` was hidden in the backup, and is so now.
  const { visible } = await choiceAt(world, 'home');
  assertEquals([...visible.values()].some((one) => one.rev === rev), false);
  await requireSameWithThem(world, 'home');
});

Deno.test('the mark of a hidden version comes with those of the others under its name', () => {
  const marks = ['upper', 'lower', 'other'].map((rev) => ({
    collection: 'c',
    rev,
    replaces: [],
  }));
  const deleted = new Map([
    ['upper', { winners: new Set<string>(), others: new Set(['lower']) }],
  ]);
  const chosen = (...revs: string[]) => {
    const left = marks.map(({ rev }) => revs.includes(rev));
    return withEarlier({ deleted }, marks, () => left.shift()!)
      .map(({ rev }) => rev);
  };
  assertEquals(chosen('upper'), ['upper', 'lower']);
  assertEquals(chosen('lower', 'other'), ['lower', 'other']);
  assertEquals(chosen(), []);
});
