// Deleting conflicts for good: section 7.5 of the Home-Facade API.
import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import type { ClearedMark } from '#altay/contract/revision.ts';
import { parseEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import { clean, KEEP_MS } from '#altay/store/clean.ts';
import {
  allCleared,
  applyCleared,
  clearConflict,
  clearConflictsBefore,
  type ClearState,
  clearState,
  prepareCleared,
  takeCleared,
} from '#altay/store/cleared.ts';
import { rows } from '#altay/store/database.ts';
import {
  applyImport,
  importRevisions,
  prepareImport,
} from '#altay/store/import.ts';
import { loadRevision } from '#altay/store/revisions.ts';
import {
  conflictsIn,
  DAY,
  dump,
  etagOf,
  event,
  exchange,
  forge,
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

/** What Home does with the marks in `all`. Returns the false ones. */
const takeAll = async (
  { store }: TestNode,
  marks: readonly ClearedMark[],
  rolledBack: boolean,
) => {
  const prepared = await prepareCleared(marks);
  return await store.write((db) =>
    Promise.resolve(
      store.commit(() =>
        takeCleared(store, db, prepared, { rolledBack, now: store.clock() })
      ),
    )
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

Deno.test('when it arrives again, no token changes and nothing is reported', async () => {
  await using both = await pair();
  const { home, facade } = both;
  const { here, there, rev } = await clash(both);
  await send(home, facade);
  const deleted = (await home.held()).find((one) => one.rev === rev)!;
  await clear(home);
  await tell(facade, await marksOf(home));
  const sealed = `${deleted.sealed.slice(0, -8)}AAAAAAA=`;
  const before = [await dump(home), await dump(facade)];
  const lists = [await listOf(here), await listOf(there)];
  for (const revision of [deleted, { ...deleted, sealed }]) {
    await importRevisions(home.store, [revision]);
    await importRevisions(facade.store, [revision]);
  }
  assertEquals([await listOf(here), await listOf(there)], lists);
  assertEquals([await dump(home), await dump(facade)], before);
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
  const { token } = await listOf(here);
  // The first one makes the second possible.
  assertEquals(await clear(home), 2);
  assertEquals(await shownIn(here), before);
  // Nothing has the name `x` any more, and still no phone has to read everything.
  assertEquals((await listOf(here)).token, token);
  assertEquals((await here.changes(token)).kind, 'ok');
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
  for (const rolledBack of [true, false]) {
    assertEquals(await takeAll(home, marks, rolledBack), []);
    assertEquals(await marksOf(home), []);
  }
});

Deno.test('a mark is checked', async () => {
  await using both = await pair();
  await clash(both);
  await clear(both.home);
  const [own] = await marksOf(both.home);
  const wrong = [
    { ...own, rev: 'x' },
    { ...own, collection: 'x' },
    { ...own, replaces: ['x'] },
  ];
  for (const mark of wrong) {
    await assertRejects(() => prepareCleared([mark]), TypeError);
  }
});

Deno.test('Home takes marks back only after it was rolled back', async () => {
  await using both = await pair();
  const { home, entry } = both;
  const { here, won } = await clash(both);
  await clear(home);
  const [own] = await marksOf(home);
  const visible = await home.read((db) =>
    rows<{ mark: string }>(
      db,
      "SELECT mark FROM revisions WHERE collection = ? AND place = 'held'",
      entry.id,
    ).map(({ mark }) => mark)
  );
  const unknown = { ...own, rev: `${newId()}.4`, replaces: visible };
  const longer = { ...own, replaces: [...own.replaces, ...visible] };
  // One that Home has never made is false. A longer list may be honest, but it has no effect.
  assertEquals(await takeAll(home, [own, longer, unknown], false), [unknown]);
  assertEquals(await marksOf(home), [own]);
  assertEquals(await shownIn(here), { x: won });
  const later = { ...unknown, replaces: own.replaces };
  assertEquals(await takeAll(home, [own, later], true), []);
  assertEquals((await marksOf(home)).length, 2);
  await requireConsistent(home);
  // Neither call can be used on the wrong node.
  await assertRejects(() => tell(home, [own]), Error, 'Home');
  await assertRejects(() => takeAll(both.facade, [own], true), Error, 'Home');
});

Deno.test('the marks can be read in pages, each from the last one before', async () => {
  await using both = await pair();
  const { home, facade, clock } = both;
  const [here, there] = [await both.atHome(), await both.atFacade()];
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    await there.put(name, event(name, 'away'), {});
    clock.tick();
    await here.put(name, event(name, 'home'), {});
  }
  await exchange(both);
  clock.tick();
  assertEquals(await clear(home), 5);
  const all = await marksOf(home);
  const revs = all.map(({ rev }) => rev);
  assertEquals(revs, revs.toSorted());
  for (const size of [1, 2, 5, 9]) {
    const found: ClearedMark[] = [];
    while (true) {
      const after = found.at(-1)?.rev;
      const page = await home.read((
        db,
      ) => [...allCleared(db, after).take(size)]);
      if (page.length === 0) break;
      await tell(facade, page);
      found.push(...page);
    }
    assertEquals(found, all);
  }
  assertEquals(await marksOf(facade), all);
});

Deno.test('one that arrives and is deleted at once ends older tokens', async () => {
  const cases = [
    ['the version', 'itself'],
    ['the version', 'a later one'],
    ['the mark', 'a later one'],
  ];
  for (const [first, what] of cases) {
    await using both = await pair();
    const { home, facade, clock } = both;
    const [here, there] = [await both.atHome(), await both.atFacade()];
    await there.put('x', event('v', 'stays'), {});
    await exchange(both);
    // A phone at the Facade writes `y` at Home, and never reads there that it is gone.
    await here.put('y', event('u', 'lost'), {});
    clock.tick();
    const revisions = (await home.held()).slice(-1);
    const [{ rev }] = revisions;
    // As if Home had deleted it already, or one that replaced it.
    const mark = what === 'itself'
      ? { rev, replaces: [] }
      : { rev: `${newId()}.1`, replaces: [await markOf(rev)] };
    const { token } = await listOf(there);
    const { store } = facade;
    const prepared = await prepareCleared([
      { collection: both.entry.id, ...mark },
    ]);
    await store.write(async (db) => {
      const arrivals = await prepareImport(store, db, revisions);
      const steps = [
        () => applyImport(store, db, arrivals, clock.now()),
        () => applyCleared(store, db, prepared, clock.now()),
      ];
      // The mark first: then it is never visible, not even within the transaction.
      if (first === 'the mark') steps.reverse();
      store.commit(() => steps.forEach((step) => step()));
    });
    assertEquals(Object.keys(await shownIn(there)), ['x']);
    const changes = await there.changes(token);
    // Nothing is left that knows the name, or it is in the history.
    if (what === 'itself') assertEquals(changes.kind, 'invalid-token');
    else {
      assert(changes.kind === 'ok');
      assertEquals(changes.removed, ['y']);
    }
    await requireConsistent(facade);
  }
});

/** What the mark of this version names, with the days since when it counts. */
const namedBy = (node: TestNode, rev: string) =>
  node.read((db) =>
    rows<{ mark: string; since: number }>(
      db,
      'SELECT mark, since FROM cleared_marks WHERE rev = ? ORDER BY since',
      rev,
    )
  );

const holds = async (node: TestNode, rev: string) =>
  await node.read((db) => loadRevision(db, rev)) !== null;

Deno.test('what a deleted conflict had replaced goes when its own 180 days are over', async () => {
  await using both = await pair();
  const { home, facade, clock } = both;
  const { here, old, rev } = await clash(both);
  await send(home, facade);
  const first = parseEtag(old)!.rev;
  // Each node counts from when it had the version that lost: Home learned of it before the last tick.
  const learned = clock.time - 1000;
  const { token } = await listOf(here);
  clock.tick(7 * DAY);
  assertEquals(await clear(home), 1);
  await tell(facade, await marksOf(home));
  // A second mark for the same one, much later, does not make it stay longer.
  clock.tick(90 * DAY);
  await tell(facade, [{
    collection: both.entry.id,
    rev: `${newId()}.1`,
    replaces: [await markOf(first)],
  }]);
  for (const node of [home, facade]) {
    assertEquals(await holds(node, rev), false);
    clock.time = learned + KEEP_MS - 1;
    await clean(node.store);
    assertEquals(await holds(node, first), true);
    clock.time += 1000 + 1;
    await clean(node.store);
    assertEquals(await holds(node, first), false);
    await requireConsistent(node);
  }
  assertEquals((await here.changes(token)).kind, 'ok');
});

Deno.test('a restored Home counts from when it had the version, or from now', async () => {
  for (const when of ['with it', 'without it']) {
    await using both = await pair();
    const { home, facade, clock } = both;
    const early = await home.backUp();
    const { rev } = await clash(both);
    await send(home, facade);
    const backup = when === 'with it' ? await home.backUp() : early;
    const learned = clock.time - 1000;
    await clear(home);
    await tell(facade, await marksOf(home));
    clock.tick(50 * DAY);
    await home.restore(backup);
    await takeAll(home, await marksOf(facade), true);
    await importRevisions(home.store, await facade.held());
    const since = (await namedBy(home, rev)).map((one) => one.since);
    const wanted = when === 'with it' ? learned : clock.time;
    assertEquals(new Set(since), new Set([wanted]));
    assertEquals(await marksOf(home), await marksOf(facade));
    await requireConsistent(home);
  }
});

Deno.test('an object with an old deletion stays while its event was just replaced', async () => {
  await using both = await pair();
  const { home, facade, clock, entry } = both;
  home.store.setCatchUp(() => Promise.resolve(true));
  const [here, there] = [await both.atHome(), await both.atFacade()];
  await here.put('x', event('u', 'first'), {});
  await exchange(both);
  // The deletion loses against an edit that it did not know, and nobody sees it.
  assertEquals((await there.remove('x', {})).kind, 'ok');
  const deleted = (await facade.held()).at(-1)!.rev;
  const won = etagOf(await here.put('x', event('u', 'home'), {}));
  await here.put('y', event('v', 'other'), {});
  await exchange(both);
  clock.tick(KEEP_MS);
  for (const node of [home, facade]) await clean(node.store);
  assertEquals(Object.keys(await shownIn(here)), ['x', 'y']);
  assertEquals(await holds(home, deleted), true);
  const good = parseEtag(won)!.rev;
  await forge(facade, entry, 'y', event('v', 'lie'), [await markOf(good)]);
  await exchange(both);
  assertEquals(Object.keys(await shownIn(here)), ['y']);
  clock.tick(KEEP_MS - 1);
  await clean(home.store);
  assertEquals(await holds(home, good), true);
  clock.tick(1);
  await clean(home.store);
  assertEquals(await holds(home, good), false);
  await requireConsistent(home);
});

Deno.test('a forged version that names later edits of Home does not end their history', async () => {
  for (const edited of ['before', 'after'] as const) {
    await using both = await pair();
    const { home, facade, clock, entry } = both;
    const here = await both.atHome();
    const before = parseEtag(etagOf(await here.put('x', event('u', '1'), {})))!;
    await here.put('y', event('v', 'other'), {});
    await exchange(both);
    // The positions that Home will use next. The Facade knows its run and its counter.
    const [run, seq] = before.rev.split('.');
    const next = await Promise.all(
      Array.from(
        { length: 9 },
        (_, i) => markOf(`${run}.${Number(seq) + i + 2}`),
      ),
    );
    await forge(facade, entry, 'y', event('v', 'lie'), next);
    await exchange(both);
    // Home can delete it before or after it gets to these positions.
    clock.tick();
    if (edited === 'after') assertEquals(await clear(home), 1);
    clock.tick(KEEP_MS);
    const later = parseEtag(etagOf(await here.put('x', event('u', '2'), {})))!;
    await exchange(both);
    if (edited === 'before') assertEquals(await clear(home), 1);
    for (const time of [0, KEEP_MS - 1]) {
      clock.tick(time);
      await clean(home.store);
      for (const { rev } of [before, later]) {
        assertEquals(await holds(home, rev), true, edited);
      }
    }
    clock.tick(1);
    await clean(home.store);
    assertEquals(await holds(home, later.rev), false);
    await requireConsistent(home);
  }
});

/** Five versions that lose. Each one names only the one before it, as if the others were more than 100 edits ago. */
async function longRow({ facade, entry }: Pair): Promise<string[]> {
  const row: string[] = [];
  for (let i = 0; i < 5; i++) {
    const last = await Promise.all(row.slice(-1).map(markOf));
    row.push(await forge(facade, entry, 'x', event('u', `${i}`), last));
  }
  return row;
}

Deno.test('nothing of a long row comes back when all of it has left the history', async () => {
  await using both = await pair();
  const { home, facade, clock, entry } = both;
  const row = await longRow(both);
  const everything = await facade.held();
  const won = etagOf(await (await both.atHome()).put('x', event('u'), {}));
  await exchange(both);
  clock.tick();
  assertEquals(await conflictsIn(home, entry.id), row.slice(-1));
  assertEquals(await clear(home), 1);
  await tell(facade, await marksOf(home));
  for (const node of [home, facade]) {
    clock.tick(KEEP_MS);
    await clean(node.store);
    for (const rev of row) assertEquals(await holds(node, rev), false);
    // From an old backup of the other one, for example.
    await importRevisions(node.store, everything.slice(0, 2));
    assertEquals(await conflictsIn(node, entry.id), []);
    await requireConsistent(node);
  }
  assertEquals(await shownIn(await both.atHome()), { x: won });
});

Deno.test('a long row that arrives after its mark does not come back either', async () => {
  await using both = await pair();
  const { home, facade, clock, entry } = both;
  const row = await longRow(both);
  const everything = await facade.held();
  await (await both.atHome()).put('x', event('u'), {});
  await home.confirm();
  // The other node knows of no more than this.
  const replaces = [await markOf(row[3])];
  const mark = { collection: entry.id, rev: row[4], replaces };
  await takeAll(home, [mark], true);
  await importRevisions(home.store, everything);
  const [{ replaces: all }] = await marksOf(home);
  const older = await Promise.all(row.slice(0, 4).map(markOf));
  assertEquals(all, older.toSorted());
  clock.tick(KEEP_MS);
  await clean(home.store);
  await importRevisions(home.store, everything.slice(0, 2));
  assertEquals(await conflictsIn(home, entry.id), []);
  await requireConsistent(home);
});

Deno.test('a node counts from its own day for what only the other one names', async () => {
  await using both = await pair();
  const { home, facade, clock, entry } = both;
  const { rev } = await clash(both);
  const learned = clock.time - 1000; // Home confirmed it before the last tick
  await send(home, facade);
  clock.tick(50 * DAY);
  const more = await markOf(`${newId()}.1`);
  await tell(facade, [{ collection: entry.id, rev, replaces: [more] }]);
  for (const { mark, since } of await namedBy(facade, rev)) {
    assertEquals(since, mark === more ? clock.time : learned);
  }
});

Deno.test('after more than 100 edits in a row the oldest stay away too', async () => {
  await using both = await pair();
  const { home, facade, entry, clock } = both;
  const [here, there] = [await both.atHome(), await both.atFacade()];
  for (let i = 0; i < 130; i++) {
    clock.tick();
    etagOf(await there.put('x', event('u', `away ${i}`), {}));
  }
  const everything = await facade.held();
  clock.tick();
  const won = etagOf(await here.put('x', event('u', 'home'), {}));
  await exchange(both);
  clock.tick();
  assertEquals((await conflictsIn(home, entry.id)).length, 1);
  assertEquals(await clear(home), 1);
  await tell(facade, await marksOf(home));
  for (const node of [home, facade]) {
    // One by one: together the later ones would replace the oldest.
    for (const revision of everything) {
      await importRevisions(node.store, [revision]);
      assertEquals(await conflictsIn(node, entry.id), []);
    }
    await requireConsistent(node);
  }
  assertEquals(await shownIn(here), { x: won });
  assertEquals(await shownIn(there), { x: won });
});

Deno.test('a restored Home does not bring it back, nor the event deleted since', async () => {
  await using both = await pair();
  const { home, facade, entry, clock } = both;
  const { here, there, rev } = await clash(both);
  await send(home, facade);
  const backup = await home.backUp();
  assertEquals(await clear(home), 1);
  const marks = await marksOf(home);
  await tell(facade, marks);
  await here.remove('x', {});
  await send(home, facade);
  assertEquals(await shownIn(there), {});
  await home.restore(backup);
  clock.tick();
  assertEquals(await conflictsIn(home, entry.id), [rev]);
  await takeAll(home, await marksOf(facade), true);
  await importRevisions(home.store, await facade.held());
  assertEquals(await shownIn(await both.atHome()), {});
  assertEquals(await conflictsIn(home, entry.id), []);
  assertEquals(await marksOf(home), marks);
  await requireConsistent(home);
});

Deno.test('a restored Facade learns again of what it had deleted', async () => {
  await using both = await pair();
  const { home, facade, entry } = both;
  const { rev } = await clash(both);
  await send(home, facade);
  const backup = await facade.backUp();
  await clear(home);
  const marks = await marksOf(home);
  await tell(facade, marks);
  await facade.restore(backup);
  assertEquals(await conflictsIn(facade, entry.id), [rev]);
  // What Home holds says nothing about it. Only the marks do.
  await importRevisions(facade.store, await home.held());
  assertEquals(await conflictsIn(facade, entry.id), [rev]);
  await tell(facade, marks);
  assertEquals(await conflictsIn(facade, entry.id), []);
  // Home still knows it, so it does not come back from there.
  await importRevisions(home.store, await facade.held());
  assertEquals(await conflictsIn(home, entry.id), []);
  await requireConsistent(facade);
});
