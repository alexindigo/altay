// A node skips a position that something names already (amendment 27): a forged version can name what a node has not
// written yet, and would hide it.
import { assert, assertEquals } from '@std/assert';
import type { Mark } from '#altay/contract/ids.ts';
import { parseEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import {
  applyCleared,
  clearConflictsBefore,
  prepareCleared,
} from '#altay/store/cleared.ts';
import { clean } from '#altay/store/clean.ts';
import { CleanedNames } from '#altay/store/cleaned-names.ts';
import { nextFree, readNode } from '#altay/store/log.ts';
import {
  asking,
  DAY,
  etagOf,
  event,
  exchange,
  forge,
  open,
  pair,
  requireConsistent,
  shownIn,
  type TestNode,
} from './setup.ts';

/** The marks of the next positions of this node. Its peer knows its run and its counter. */
async function nextMarks(node: TestNode, count: number): Promise<Mark[]> {
  const { seq } = await node.read(readNode);
  return await Promise.all(
    Array.from(
      { length: count },
      (_, i) => markOf(`${node.store.run}.${seq + 1 + i}`),
    ),
  );
}

for (const role of ['home', 'facade'] as const) {
  for (const what of ['a held version', 'a deleted conflict'] as const) {
    Deno.test(`an edit is shown though ${what} names the next positions, at ${role}`, async () => {
      await using both = await pair();
      const { home, facade, clock, entry, phone } = both;
      const node = both[role];
      const peer = role === 'home' ? facade : home;
      const calendar = await open(node, phone, 'work');
      const before = etagOf(await calendar.put('x', event('u', '1'), {}));
      await calendar.put('y', event('v', 'other'), {});
      await exchange(both);
      const lie = await nextMarks(node, 100);
      const forged = await forge(peer, entry, 'y', event('v', 'lie'), lie);
      await exchange(both);
      if (what === 'a deleted conflict') {
        clock.tick();
        const { store } = home;
        await store.write((db) =>
          Promise.resolve(store.commit(() => {
            clearConflictsBefore(store, db, store.clock());
          }))
        );
        const marks = await prepareCleared([
          { collection: entry.id, rev: forged, replaces: lie },
        ]);
        await facade.store.write((db) =>
          Promise.resolve(facade.store.commit(() => {
            applyCleared(facade.store, db, marks, clock.now());
          }))
        );
      }
      const etag = etagOf(
        await calendar.put('x', event('u', '2'), { match: [before] }),
      );
      const made = etagOf(await calendar.put('z', event('w'), {}));
      assert(!lie.includes(await markOf(parseEtag(etag)!.rev)));
      const shown = await shownIn(calendar);
      assertEquals([shown.x, shown.z], [etag, made]);
      await exchange(both);
      assertEquals(await shownIn(await open(peer, phone, 'work')), shown);
      await requireConsistent(node);
      await requireConsistent(peer);
    });
  }
}

Deno.test('a deletion and a rename take free positions too', async () => {
  await using both = await pair();
  const { home, facade, entry, phone } = both;
  const calendar = await both.atHome();
  for (const name of ['x', 'y', 'z']) {
    await calendar.put(name, event(name), {});
  }
  await exchange(both);
  const lie = await nextMarks(home, 100);
  await forge(facade, entry, 'z', event('z', 'lie'), lie);
  await exchange(both);
  assertEquals((await calendar.remove('x', {})).kind, 'ok');
  const session = (await home.vault.unlock('zo\u00eb', phone.password))!;
  const at = (name: string) => ({ path: 'work', name });
  assertEquals((await session.move(at('y'), at('w'), {}, false)).kind, 'ok');
  assertEquals(Object.keys(await shownIn(calendar)), ['w', 'z']);
  await exchange(both);
  assertEquals(
    await shownIn(await both.atFacade()),
    await shownIn(calendar),
  );
});

Deno.test('a name in another calendar does not matter', async () => {
  await using both = await pair();
  const { home } = both;
  const calendar = await both.atHome();
  const { seq } = await home.read(readNode);
  const [next] = await nextMarks(home, 1);
  await home.sql(
    "INSERT INTO cleared VALUES ('x.1', ?, 'AAAAAAAAAAAA')",
    newId(),
  );
  await home.sql(
    "INSERT INTO cleared_marks VALUES (?, ?, 'x.1', 0)",
    newId(),
    next,
  );
  const { rev } = parseEtag(etagOf(await calendar.put('x', event('u'), {})))!;
  assertEquals(rev, `${home.store.run}.${seq + 1}`);
});

Deno.test('however many positions are named, few are looked at', async () => {
  const named = 1_000_000;
  let looked = 0;
  const free = (from: number, until: number) =>
    nextFree(from, (seq) => {
      looked++;
      return Promise.resolve(seq > until);
    });
  assertEquals(await free(7, 7), 8);
  assertEquals(looked, 1);
  for (let i = 0; i < 1000; i++) {
    looked = 0;
    const found = await free(7, 7 + named);
    assert(found > 7 + named && found < 7 + 16 * named);
    assert(looked < 60);
  }
});

for (const role of ['home', 'facade'] as const) {
  Deno.test(`an edit is shown at both, though only the other node still has what names its position, at ${role}`, async () => {
    await using both = await pair();
    const { home, facade, clock, entry, phone } = both;
    const node = both[role];
    const peer = role === 'home' ? facade : home;
    const calendar = await open(node, phone, 'work');
    await calendar.put('x', event('u'), {});
    await exchange(both);
    const lie = await nextMarks(node, 100);
    await forge(peer, entry, 'x', event('u', 'lie'), lie);
    await exchange(both);
    assertEquals((await calendar.remove('x', {})).kind, 'ok');
    await exchange(both);
    clock.tick(181 * DAY);
    node.store.setCatchUp(asking(() => Promise.resolve(true)));
    await clean(node.store);
    const items = async (one: TestNode) =>
      (await one.held()).filter(({ kind }) => kind !== 'props').length;
    assertEquals([await items(node), await items(peer)], [0, 3]);
    const made = etagOf(await calendar.put('z', event('w'), {}));
    await exchange(both);
    assertEquals(await shownIn(calendar), { z: made });
    assertEquals(await shownIn(await open(peer, phone, 'work')), { z: made });
  });
}

Deno.test('the memory of cleaned up names has a limit, and then a new run begins', async () => {
  await using both = await pair();
  const { home } = both;
  const calendar = await both.atHome();
  const { run, cleanedNames } = home.store;
  const lie = await nextMarks(home, 5);
  cleanedNames.add(lie);
  const named = parseEtag(etagOf(await calendar.put('x', event('u'), {})))!;
  assert(!lie.includes(await markOf(named.rev)));
  assertEquals(home.store.run, run);

  cleanedNames.add(Array.from({ length: 100_000 }, (_, i) => `${i}` as Mark));
  assert(cleanedNames.isFull);
  const { rev } = parseEtag(etagOf(await calendar.put('y', event('v'), {})))!;
  assert(home.store.run !== run && rev.startsWith(home.store.run));
  assert(!cleanedNames.isFull);
  assertEquals(Object.keys(await shownIn(calendar)), ['x', 'y']);
});

Deno.test('only so many names are kept, however many are added', () => {
  const names = new CleanedNames(2);
  const [a, b, c] = ['a', 'b', 'c'] as Mark[];
  names.add([a, b, a]);
  assertEquals([names.has(a), names.has(c), names.isFull], [
    true,
    false,
    false,
  ]);
  names.add([c, a]);
  assertEquals([names.has(a), names.isFull], [false, true]);
  names.add([a]);
  assertEquals(names.has(a), false);
  names.forget();
  assertEquals(names.isFull, false);
  names.add([a]);
  assertEquals(names.has(a), true);
});
