// Deleting conflicts for good: section 7.5 of the Home-Facade API.
import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import type { ClearedMark } from '#altay/contract/revision.ts';
import { newId } from '#altay/crypto/ids.ts';
import { clean } from '#altay/store/clean.ts';
import {
  allCleared,
  applyCleared,
  clearConflict,
  clearConflictsBefore,
  type ClearState,
  clearState,
  prepareCleared,
  unknownCleared,
} from '#altay/store/cleared.ts';
import { rows } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import { loadRevision } from '#altay/store/revisions.ts';
import {
  conflictsIn,
  DAY,
  etagOf,
  event,
  exchange,
  listOf,
  login,
  type Pair,
  pair,
  requireConsistent,
  send,
  shownIn,
  type TestNode,
} from './setup.ts';

const marksOf = (node: TestNode) => node.read((db) => [...allCleared(db)]);

/** All that lost before now, as the timer does it. */
const clear = ({ store }: TestNode) =>
  store.write((db) =>
    Promise.resolve(store.commit(
      () => clearConflictsBefore(store, db, store.clock()),
      { urgent: true },
    ))
  );

/** What the link does with the entries, or with the marks of a full exchange. */
const tell = async ({ store }: TestNode, marks: readonly ClearedMark[]) => {
  const prepared = await prepareCleared(marks);
  await store.write((db) =>
    Promise.resolve(store.commit(
      () => applyCleared(store, db, prepared, store.clock()),
      { urgent: true },
    ))
  );
};

const stateOf = (node: TestNode, rev: string): Promise<ClearState | null> =>
  node.read((db) => clearState(db, rev));

const places = (node: TestNode) =>
  node.read((db) =>
    rows<{ rev: string; place: string }>(
      db,
      "SELECT rev, place FROM revisions WHERE kind = 'item' ORDER BY id",
    )
  );

/** `x` was changed on both sides. The version of the Facade loses, and has an older one below it. */
async function clash(both: Pair) {
  const { home, facade, clock, entry } = both;
  const [here, there] = [await both.atHome(), await both.atFacade()];
  const old = etagOf(await here.put('x', event('u', 'first'), {}));
  await exchange(both);
  const lost = etagOf(await there.put('x', event('u', 'away'), {}));
  clock.tick();
  const won = etagOf(await here.put('x', event('u', 'home'), {}));
  await send(facade, home);
  clock.tick();
  const [rev] = await conflictsIn(home, entry.id);
  return { here, there, old, lost, won, rev };
}

Deno.test('a deleted conflict leaves only its mark, on both nodes', async () => {
  await using both = await pair();
  const { home, facade, entry } = both;
  const { here, there, lost, won, rev } = await clash(both);
  await send(home, facade);
  const before = [await listOf(here), await listOf(there)];
  const { token } = await both.atHome();
  assertEquals(await stateOf(home, rev), 'ready');
  assertEquals(await clear(home), 1);
  assertEquals(await stateOf(home, rev), null);
  const [mark, ...more] = await marksOf(home);
  assertEquals([mark.collection, mark.rev, more], [entry.id, rev, []]);
  const logged = await home.read((db) =>
    rows<{ data: string }>(db, "SELECT data FROM log WHERE type = 'cleared'")
      .map(({ data }) => JSON.parse(data))
  );
  assertEquals(logged, [mark]);
  await tell(facade, [mark]);
  await tell(facade, [mark]);
  for (const node of [home, facade]) {
    assertEquals(await conflictsIn(node, entry.id), []);
    assertEquals(await marksOf(node), [mark]);
    assertEquals(await node.read((db) => loadRevision(db, rev)), null);
    await requireConsistent(node);
  }
  // Apps notice nothing, and their tokens stay good.
  assertEquals([await listOf(here), await listOf(there)], before);
  assertEquals((await here.changes(token)).kind, 'ok');
  // Its ETag is known as an older one, on both nodes.
  for (const calendar of [here, there]) {
    const late = await calendar.put('x', event('u', 'late'), { match: [lost] });
    assertEquals(late.kind, 'precondition-failed');
    assertEquals(await shownIn(calendar), { x: won });
  }
});

Deno.test('nothing of it comes back, in whatever order it arrives', async () => {
  await using both = await pair();
  const { home, facade, entry } = both;
  const { here, won } = await clash(both);
  const everything = [...await home.held(), ...await facade.held()];
  await clear(home);
  for (const revisions of [everything, everything.toReversed()]) {
    await importRevisions(home.store, revisions);
    assertEquals(await conflictsIn(home, entry.id), []);
    assertEquals(await shownIn(here), { x: won });
  }
  // The mark can also be there first.
  await tell(facade, await marksOf(home));
  await importRevisions(facade.store, everything);
  assertEquals(await conflictsIn(facade, entry.id), []);
  assertEquals(await shownIn(await both.atFacade()), { x: won });
  await requireConsistent(home);
  await requireConsistent(facade);
});

Deno.test('the text stays aside while the log of the Facade needs it', async () => {
  await using both = await pair();
  const { home, facade, entry } = both;
  const there = await both.atFacade();
  const here = await both.atHome();
  await there.put('x', event('u', 'away'), {});
  both.clock.tick();
  await here.put('x', event('u', 'home'), {});
  // Home has it, but its confirmation is still on the way.
  await importRevisions(home.store, await facade.held());
  both.clock.tick();
  await send(home, facade);
  await clear(home);
  const [mark] = await marksOf(home);
  await tell(facade, [mark]);
  assertEquals((await places(facade)).map(({ place }) => place), [
    'quarantined',
    'held',
  ]);
  assertEquals(await conflictsIn(facade, entry.id), []);
  await facade.confirm();
  await clean(facade.store);
  assertEquals((await places(facade)).map(({ place }) => place), ['held']);
  await requireConsistent(facade);
});

Deno.test('it waits until the public server has it', async () => {
  await using both = await pair();
  const { home, facade, entry } = both;
  await (await both.atHome()).put('x', event('u', 'home'), {});
  both.clock.tick();
  await (await both.atFacade()).put('x', event('u', 'away'), {});
  await importRevisions(home.store, await facade.held());
  both.clock.tick();
  const [rev] = await conflictsIn(home, entry.id);
  assertEquals(await stateOf(home, rev), 'server');
  assertEquals(await clear(home), 0);
  await home.confirm();
  assertEquals(await stateOf(home, rev), 'ready');
  assertEquals(await clear(home), 1);
});

Deno.test('a hidden one waits for the other version with its name', async () => {
  await using both = await pair();
  const { home, facade, entry } = both;
  const [here, there] = [await both.atHome(), await both.atFacade()];
  await there.put('x', event('other', 'under it'), {});
  both.clock.tick();
  await here.put('x', event('u', 'hidden'), {});
  both.clock.tick();
  await there.put('y', event('u', 'visible'), {});
  await exchange(both);
  both.clock.tick();
  const before = await shownIn(here);
  assertEquals(Object.keys(before), ['y']);
  const [under] = await conflictsIn(home, entry.id);
  const hidden = await home.read((db) =>
    rows<{ rev: string }>(
      db,
      'SELECT rev FROM conflicts WHERE rev <> ?',
      under,
    )[0].rev
  );
  assertEquals(await stateOf(home, hidden), 'other-version');
  assertEquals(await stateOf(home, under), 'ready');
  // The first one makes the second possible.
  assertEquals(await clear(home), 2);
  assertEquals(await shownIn(here), before);
  await tell(facade, await marksOf(home));
  assertEquals(await shownIn(there), before);
  await requireConsistent(home);
  await requireConsistent(facade);
});

Deno.test('the days count from when it began to lose, also for properties', async () => {
  await using both = await pair();
  const { home, facade, clock } = both;
  await (await both.atFacade()).setProps({ color: '#000001' });
  clock.tick();
  await (await both.atHome()).setProps({ color: '#000002' });
  clock.tick(400 * DAY);
  await send(facade, home);
  const learned = clock.time;
  const before = (time: number) =>
    home.store.write((db) =>
      Promise.resolve(
        home.store.commit(() => clearConflictsBefore(home.store, db, time)),
      )
    );
  assertEquals(await before(learned), 0);
  assertEquals(await before(learned + 1), 1);
  assertEquals((await both.atHome()).props.color, '#000002');
  await requireConsistent(home);
});

Deno.test('only Home deletes conflicts, and a removed calendar has no marks', async () => {
  await using both = await pair();
  const { home, facade, phone } = both;
  const { rev } = await clash(both);
  await facade.store.write((db) => {
    const change = () => clearConflict(facade.store, db, rev);
    assertThrows(() => facade.store.commit(change), Error, 'Home');
    return Promise.resolve();
  });
  await clear(home);
  const marks = await marksOf(home);
  assertEquals(marks.length, 1);
  await (await login(home, phone)).removeCollection('work');
  assertEquals(await marksOf(home), []);
  await tell(home, marks);
  assertEquals(await marksOf(home), []);
});

Deno.test('a mark is checked, and Home can tell which ones it has not made', async () => {
  await using both = await pair();
  const { home, entry } = both;
  await clash(both);
  await clear(home);
  const [own] = await marksOf(home);
  const other = { ...own, rev: `${newId()}.4` };
  const unknown = await home.read((db) => unknownCleared(db, [own, other]));
  assertEquals(unknown, [other]);
  const wrong = [
    { ...own, rev: 'x' },
    { ...own, collection: 'x' },
    { ...own, replaces: ['x'] },
  ];
  for (const mark of wrong) {
    await assertRejects(() => prepareCleared([mark]), TypeError);
  }
  assert(own.collection === entry.id);
  const from = await home.read((db) => [...allCleared(db, own.rev)]);
  assertEquals(from, []);
});
