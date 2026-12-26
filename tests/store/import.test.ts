import { assertEquals, assertRejects } from '@std/assert';
import type { Revision } from '#altay/contract/revision.ts';
import { newId } from '#altay/crypto/ids.ts';
import { row, rows } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import { readNode } from '#altay/store/log.ts';
import {
  closePair,
  dump,
  etagOf,
  event,
  login,
  pair,
  requireConsistent,
  send,
  shownIn,
  type TestNode,
} from './setup.ts';

const places = (node: TestNode) =>
  node.read((db) =>
    rows<{ place: string; n: number }>(
      db,
      'SELECT place, count(*) n FROM revisions GROUP BY place ORDER BY place',
    ).map(({ place, n }) => `${place} ${n}`)
  );

/** A revision whose content is not what it says. */
function spoiled(revision: Revision): Revision {
  return { ...revision, time: revision.time + 1 };
}

Deno.test('a revision that arrives again changes nothing', async () => {
  const both = await pair();
  await (await both.atFacade()).put('x', event('u'), {});
  const revisions = await both.facade.held();
  await importRevisions(both.home.store, [...revisions, ...revisions]);
  const before = await dump(both.home);
  await importRevisions(both.home.store, revisions);
  assertEquals(await dump(both.home), before);
  await closePair(both);
});

Deno.test('an own revision that comes back is shared from then on', async () => {
  const both = await pair();
  await (await both.atHome()).put('x', event('u'), {});
  const shared = () =>
    both.home.read((db) =>
      rows(db, 'SELECT shared FROM revisions WHERE shared IS NULL').length
    );
  assertEquals(await shared(), 1);
  await importRevisions(both.home.store, await both.home.held());
  assertEquals(await shared(), 0);
  await closePair(both);
});

Deno.test('one that a held revision replaces goes to history', async () => {
  const both = await pair();
  const calendar = await both.atFacade();
  await calendar.put('x', event('u', '1'), {});
  const last = etagOf(await calendar.put('x', event('u', '2'), {}));
  const [, first, second] = await both.facade.held();
  await importRevisions(both.home.store, [second]);
  assertEquals(await shownIn(await both.atHome()), { x: last });
  await importRevisions(both.home.store, [first]);
  assertEquals(await shownIn(await both.atHome()), { x: last });
  await requireConsistent(both.home);
  await closePair(both);
});

Deno.test('Home does not trust, but keeps, and tells the Facade once', async () => {
  const both = await pair();
  await (await both.atFacade()).put('x', event('u'), {});
  const [props, item] = await both.facade.held();
  const stranger = { ...item, collection: newId(), rev: `${newId()}.1` };
  const wrong = [spoiled(item), stranger];
  await importRevisions(both.home.store, wrong);
  await importRevisions(both.home.store, wrong);
  assertEquals(await places(both.home), ['held 1', 'quarantined 2']);
  assertEquals(await shownIn(await both.atHome()), {});
  const entries = await both.home.read((db) =>
    rows<{ data: string }>(
      db,
      "SELECT data FROM log WHERE type = 'rejected' ORDER BY seq",
    ).map(({ data }) => JSON.parse(data))
  );
  assertEquals(entries, wrong.map(({ rev }) => ({ rev })));
  // Even the right content cannot undo it: the Facade has removed it for good.
  await importRevisions(both.home.store, [item, props]);
  assertEquals(await shownIn(await both.atHome()), {});
  await requireConsistent(both.home);
  await closePair(both);
});

Deno.test('a Facade ignores what was rejected or belongs to a removed calendar', async () => {
  const both = await pair();
  await (await both.atHome()).put('x', event('u'), {});
  const [props, item] = await both.home.held();
  await both.facade.sql('INSERT INTO rejected (rev) VALUES (?)', item.rev);
  await importRevisions(both.facade.store, [item]);
  assertEquals(await shownIn(await both.atFacade()), {});
  const gone = newId();
  await both.facade.sql("INSERT INTO removed VALUES (?, 'collection')", gone);
  const late = { ...props, collection: gone, rev: `${newId()}.1` };
  await importRevisions(both.facade.store, [late]);
  assertEquals(await places(both.facade), ['held 1']);
  await closePair(both);
});

Deno.test('Home keeps edits to a removed calendar as history', async () => {
  const both = await pair();
  await (await both.atFacade()).put('x', event('u'), {});
  await (await login(both.home, both.phone)).removeCollection('work');
  await send(both.facade, both.home);
  assertEquals(await places(both.home), ['removed 2']);
  const known = await both.home.read((db) =>
    row(db, 'SELECT 1 FROM collections')
  );
  assertEquals(known, undefined);
  await requireConsistent(both.home);
  await closePair(both);
});

Deno.test('a phone hears of a name that goes because another one arrives', async () => {
  const both = await pair();
  const there = await both.atHome();
  await there.put('x', event('u'), {});
  await send(both.home, both.facade);
  const calendar = await both.atFacade();
  const arrives = async () => {
    const { token } = await both.atFacade();
    const [last] = (await both.home.held()).slice(-1);
    await importRevisions(both.facade.store, [last]);
    const changes = await calendar.changes(token);
    if (changes.kind !== 'ok') throw new Error(changes.kind);
    return [changes.changed.map(({ name }) => name), changes.removed];
  };
  // A rename of which only the new item is here yet.
  const session = await login(both.home, both.phone);
  const at = (name: string) => ({ path: 'work', name });
  await session.move(at('x'), at('y'), {}, false);
  assertEquals(await arrives(), [['y'], ['x']]);
  // A better item with the same UID hides the one that was visible.
  await calendar.put('a', event('v'), {});
  both.clock.tick();
  await there.put('b', event('v'), {});
  assertEquals(await arrives(), [['b'], ['a']]);
  await closePair(both);
});

Deno.test('something that is no revision is refused as a whole', async () => {
  const both = await pair();
  await (await both.atFacade()).put('x', event('u'), {});
  const [, item] = await both.facade.held();
  const before = await dump(both.home);
  for (const change of [{ rev: 'x' }, { sealed: '' }, { replaces: ['no'] }]) {
    await assertRejects(
      () => importRevisions(both.home.store, [item, { ...item, ...change }]),
      TypeError,
    );
  }
  assertEquals(await dump(both.home), before);
  await closePair(both);
});

Deno.test('an error while storing leaves nothing, not even a used seq', async () => {
  const both = await pair();
  await (await both.atHome()).put('y', event('v'), {});
  await (await both.atFacade()).put('x', event('u'), {});
  const revisions = await both.facade.held();
  await both.home.store.write((db) => {
    db.exec(`CREATE TEMP TRIGGER fail BEFORE UPDATE OF pos ON objects
      BEGIN SELECT RAISE(ABORT, 'injected'); END`);
    return Promise.resolve();
  });
  const before = await dump(both.home);
  const calendar = await both.atHome();
  const session = await login(both.home, both.phone);
  const to = { path: 'work', name: 'z' };
  const tries = [
    () => importRevisions(both.home.store, revisions),
    () => importRevisions(both.home.store, revisions.map(spoiled)),
    () => calendar.put('x', event('u'), {}),
    () => calendar.put('y', event('v'), {}),
    () => calendar.remove('y', {}),
    () => calendar.setProps({ color: '#ffffff' }),
    () => session.move({ path: 'work', name: 'y' }, to, {}, false),
    () => session.create('calendar', 'new', calendar.props),
  ];
  for (const attempt of tries) {
    await assertRejects(async () => void await attempt(), Error, 'injected');
    assertEquals(await dump(both.home), before);
  }
  await both.home.store.write((db) => {
    db.exec('DROP TRIGGER fail');
    return Promise.resolve();
  });
  const { seq } = await both.home.read(readNode);
  const etag = etagOf(await calendar.put('x', event('u'), {}));
  assertEquals(etag.split('~')[0], `"${both.home.store.run}.${seq + 1}`);
  await closePair(both);
});
