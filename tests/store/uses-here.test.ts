// What a Facade remembers of its devices for Home: in memory, to the minute, and nothing else.
import { assert, assertEquals } from '@std/assert';
import { newId } from '#altay/crypto/ids.ts';
import { MAX_USES } from '#altay/net/link-calls.ts';
import { USE_STEP_MS } from '#altay/store/last-use.ts';
import { UsesHere } from '#altay/store/uses-here.ts';
import { login, pair, single } from './setup.ts';

Deno.test('only what is new since a number is told, to the minute', () => {
  const uses = new UsesHere();
  const [one, two] = [newId(), newId()];
  assertEquals(uses.since(0), { uses: [], through: 0 });
  uses.note(one, USE_STEP_MS + 1);
  uses.note(two, 2 * USE_STEP_MS - 1);
  uses.note(one, 2 * USE_STEP_MS - 1);
  const both = {
    uses: [one, two].map((device) => ({ device, time: USE_STEP_MS })),
    through: 2,
  };
  assertEquals(uses.since(0), both);
  assertEquals(uses.since(2), { uses: [], through: 2 });
  uses.note(one, 2 * USE_STEP_MS);
  const later = { device: one, time: 2 * USE_STEP_MS };
  assertEquals(uses.since(2), { uses: [later], through: 3 });
  // Of each device only the last time.
  assertEquals(uses.since(0), { uses: [both.uses[1], later], through: 3 });
  // Also of a clock that was put back.
  uses.note(one, 0);
  assertEquals(uses.since(3).uses, [{ device: one, time: 0 }]);
});

Deno.test('what is too much for one answer comes with the next ones', () => {
  const uses = new UsesHere();
  const devices = Array.from({ length: 2 * MAX_USES + 1 }, newId);
  for (const device of devices) uses.note(device, 0);
  const told: string[] = [];
  const sizes: number[] = [];
  let number = 0;
  while (true) {
    const { uses: some, through } = uses.since(number);
    if (some.length === 0) break;
    sizes.push(some.length);
    told.push(...some.map(({ device }) => device));
    number = through;
  }
  assertEquals(sizes, [MAX_USES, MAX_USES, 1]);
  assertEquals(told, devices);
});

Deno.test('somebody hears of the first use of each device, and of no other', () => {
  const uses = new UsesHere();
  let heard = 0;
  const [one, two] = [newId(), newId()];
  uses.note(one, 0); // Nobody listens.
  uses.onFirst(() => heard++);
  uses.note(one, USE_STEP_MS);
  assertEquals(heard, 0);
  uses.note(two, 0);
  uses.note(two, USE_STEP_MS);
  assertEquals(heard, 1);
  uses.onFirst(null);
  uses.note(newId(), 0);
  assertEquals(heard, 1);
});

Deno.test('a Facade notes who gets in, writes nothing for it, and has forgotten it after a restart', async () => {
  await using both = await pair();
  const { facade, phone } = both;
  const { device } = phone.record;
  const changes = () =>
    facade.read((db) => db.prepare('PRAGMA data_version').get());
  const files = async () => {
    const all = [];
    for (const file of [facade.path, `${facade.path}-wal`]) {
      all.push((await Deno.readFile(file)).toBase64());
    }
    return all;
  };
  await login(facade, phone);
  facade.clock.tick(USE_STEP_MS);
  const before = [await changes(), await files()];
  await login(facade, phone);
  assertEquals([await changes(), await files()], before);
  assertEquals(facade.store.usesHere.since(0).uses, [
    { device, time: facade.clock.time },
  ]);
  assert(facade.store.lastUse.isEmpty);
  await facade.restart();
  assertEquals(facade.store.usesHere.since(0).uses, []);
});

Deno.test('Home has no such notes, because it knows itself', async () => {
  const { node, phone } = await single();
  await using _ = node;
  await login(node, phone);
  assertEquals(node.store.usesHere.since(0).uses, []);
});
