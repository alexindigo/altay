// The rules for refused edits, by their numbers in section 2 of addendum 4 to wave 2.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { RefusedEntry, Revision } from '#altay/contract/revision.ts';
import type { Collection } from '#altay/contract/vault.ts';
import { newId } from '#altay/crypto/ids.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import { openRevision } from '#altay/crypto/revision.ts';
import { writeAccess } from '#altay/store/access.ts';
import { row, rows } from '#altay/store/database.ts';
import {
  applyRefused,
  importRefused,
  prepareRefused,
  reasonOf,
} from '#altay/store/refuse.ts';
import {
  deleteRefused,
  listRefused,
  loadRefused,
  unconfirmedRefused,
} from '#altay/store/refused.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import {
  dump,
  etagOf,
  event,
  exchange,
  listOf,
  login,
  newPhone,
  open,
  type Pair,
  pair,
  single,
  type TestNode,
  withCollections,
} from './setup.ts';

const listed = (node: TestNode) => node.read((db) => listRefused(db));

const waiting = (node: TestNode): Promise<RefusedEntry[]> =>
  node.read((db) => [...unconfirmedRefused(db)].map(({ entry }) => entry));

async function keep(
  calendar: Collection,
  name: string,
  uid: string,
  text: string,
) {
  return (await calendar.keepRefused(name, event(uid, text))).kind;
}

/** Both nodes have `x`, and an app at the Facade lost an edit of it. */
async function refusedThere(both: Pair): Promise<RefusedEntry> {
  await (await both.atHome()).put('x', event('u', 'shown'), {});
  await exchange(both);
  assertEquals(await keep(await both.atFacade(), 'x', 'u', 'lost'), 'kept');
  return (await waiting(both.facade))[0];
}

Deno.test('a refused edit has its content, its device, its person and its times', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const calendar = await work();
  const old = etagOf(await calendar.put('x', event('u', '1'), {}));
  await calendar.put('x', event('u', '2'), {});
  const item = event('u', 'lost');
  const answer = await calendar.put('x', item, { match: [old] });
  assertEquals(answer.kind, 'precondition-failed');
  assertEquals(await calendar.keepRefused('x', item), { kind: 'kept' });
  const [edit] = await listed(node);
  assertEquals([edit.device, edit.account], [
    phone.record.device,
    phone.account,
  ]);
  const { time } = node.clock;
  assertEquals([edit.time, edit.learned, edit.here], [time, time, true]);
  const found = await node.read((db) => loadRefused(db, edit.rev));
  const { revision } = found!;
  const keys = await collectionKeys(entry);
  const plain = await openRevision(keys, revision);
  assertEquals(plain, { kind: 'item', name: 'x', uid: 'u', ...item });
});

Deno.test('rule 1: nothing that decides about versions or that apps see has changed', async () => {
  await using both = await pair();
  for (const node of [both.home, both.facade]) {
    const calendar = await open(node, both.phone, 'work');
    await calendar.put('x', event('u', '1'), {});
    const before = await listOf(calendar);
    const { token } = before;
    const tables = () =>
      node.read((db) =>
        ['revisions', 'replaces', 'objects', 'collections'].map((name) =>
          rows(db, `SELECT * FROM ${name}`)
        )
      );
    const old = await tables();
    for (const [name, uid] of [['x', 'u'], ['new', 'v'], ['y', 'u']]) {
      assertEquals(
        await keep(calendar, name, uid, 'lost'),
        name === 'y'
          // The same item by its UID, and the same text.
          ? 'not-kept'
          : 'kept',
      );
    }
    assertEquals(await tables(), old);
    assertEquals(await listOf(calendar), before);
    assertEquals(await calendar.changes(token), {
      kind: 'ok',
      token,
      changed: [],
      removed: [],
    });
    // Nor does the next edit replace it.
    const [{ rev }] = await listed(node);
    const etag = etagOf(await calendar.put('x', event('u', '2'), {}));
    const [last] = (await node.held()).slice(-1);
    assert(etag.includes(last.rev) && last.replaces.length === 1);
    assert((await node.read((db) => loadRefused(db, rev))) !== null);
  }
});

Deno.test('rule 2: only valid content of a device that may write there', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const reader = await newPhone([{ ...entry, access: 'read' }]);
  await writeAccess(node.store, { devices: [reader] });
  const calendar = await work();
  const reading = await open(node, reader, 'work');
  assertEquals(await keep(reading, 'x', 'u', 'lost'), 'not-kept');
  assertEquals(await keep(calendar, 'a/b', 'u', 'lost'), 'not-kept');
  const wrong = { contentType: 'text/calendar', body: 'nonsense' };
  assertEquals((await calendar.keepRefused('x', wrong)).kind, 'not-kept');
  // The access can be taken away while the request runs, and then the device too.
  const reduced = await withCollections(phone, [{ ...entry, access: 'read' }]);
  await writeAccess(node.store, { devices: [reduced] });
  assertEquals(calendar.access, 'write');
  assertEquals(await keep(calendar, 'x', 'u', 'lost'), 'not-kept');
  await node.sql('DELETE FROM devices');
  assertEquals(await keep(calendar, 'x', 'u', 'lost'), 'not-kept');
  assertEquals(await listed(node), []);
});

Deno.test('rule 3: what a version says already is not lost, however it is written', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u', 'first'), {});
  await calendar.put('x', event('u', 'second'), {});
  const session = await login(node, phone);
  const at = (name: string) => ({ path: 'work', name });
  await session.move(at('x'), at('y'), {}, false);
  const { contentType, body } = event('u', 'first');
  const written = body.replaceAll('\n', '\r\n')
    .replace('SUMMARY', 'DTSTAMP:20261226T100000Z\r\nSUMMARY');
  for (const name of ['x', 'y', 'z']) {
    const old = await calendar.keepRefused(name, {
      contentType,
      body: written,
    });
    assertEquals(old.kind, 'not-kept');
  }
  // Repeated by the same app, and by another one.
  const second = await newPhone([entry]);
  await writeAccess(node.store, { devices: [second] });
  assertEquals(await keep(calendar, 'y', 'u', 'lost'), 'kept');
  node.clock.tick();
  assertEquals(await keep(calendar, 'y', 'u', 'lost'), 'not-kept');
  const other = await open(node, second, 'work');
  assertEquals(await keep(other, 'y', 'u', 'lost'), 'not-kept');
  assertEquals(await keep(other, 'y', 'u', 'lost too'), 'kept');
  // Another item can say the same.
  assertEquals(await keep(calendar, 'w', 'w', 'first'), 'kept');
  assertEquals((await listed(node)).length, 3);
});

Deno.test('rule 4: it ends when a later version says the same, on both nodes', async () => {
  await using both = await pair();
  for (const node of [both.home, both.facade]) {
    const calendar = await open(node, both.phone, 'work');
    await calendar.put('x', event('u', `shown ${node.role}`), {});
    await keep(calendar, 'x', 'u', 'lost');
    await keep(calendar, 'x', 'u', 'lost too');
    await calendar.put('x', event('u', 'other'), {});
    assertEquals((await listed(node)).length, 2);
    await calendar.put('x', event('u', 'lost'), {});
    const [left] = await listed(node);
    assertEquals((await listed(node)).length, 1);
    await calendar.put('x', event('u', 'lost too'), {});
    assertEquals(await listed(node), []);
    const entries = await node.read((db) =>
      rows(db, "SELECT * FROM log WHERE type = 'refused'")
    );
    assertEquals(entries, []);
    assert(left.collection === both.entry.id);
  }
});

Deno.test('rule 4: a version from the Facade ends a refused edit at Home', async () => {
  await using both = await pair();
  const home = await both.atHome();
  await home.put('x', event('u', 'shown'), {});
  await exchange(both);
  await keep(home, 'x', 'u', 'lost');
  await (await both.atFacade()).put('x', event('u', 'lost'), {});
  assertEquals((await listed(both.home)).length, 1);
  await exchange(both);
  assertEquals(await listed(both.home), []);
});

Deno.test('rule 5: when it fails nothing is thrown, and the reserve stays', async () => {
  let released = 0;
  let whole = true;
  const reserve: Reserve = {
    refill: () => whole,
    hasRoom: () => whole,
    release: () => ++released > 0,
  };
  const { node, work } = await single({ reserve });
  await using _ = node;
  const calendar = await work();
  whole = false;
  const item = event('secret', 'secret');
  assertEquals(await calendar.keepRefused('x', item), {
    kind: 'failed',
    reason: 'StorageFullError',
  });
  assertEquals(released, 0);
  whole = true;
  const before = await dump(node);
  await node.store.write((db) => {
    db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON refused
      BEGIN SELECT RAISE(ABORT, 'secret'); END`);
    return Promise.resolve();
  });
  const failed = await calendar.keepRefused('x', item);
  assert(failed.kind === 'failed' && !failed.reason.includes('secret'));
  assertEquals(await dump(node), before);
  await node.store.close();
  assertEquals((await calendar.keepRefused('x', item)).kind, 'failed');
});

Deno.test('the reason of a failure is only its kind', () => {
  assertEquals(reasonOf(new TypeError('secret')), 'TypeError');
  const full = Object.assign(new Error('secret'), { errcode: 13 });
  assertEquals(reasonOf(full), 'Error 13');
  assertEquals(reasonOf('secret'), 'unknown');
});

Deno.test('rule 6: Home learns of it later, and from then on the days count', async () => {
  await using both = await pair();
  const { home, facade, clock, phone } = both;
  const entry = await refusedThere(both);
  const { time } = clock;
  const { token } = await both.atHome();
  clock.tick(5000);
  await importRefused(home.store, [entry]);
  await importRefused(home.store, [entry]);
  assertEquals(await listed(home), [{
    rev: entry.revision.rev,
    collection: both.entry.id,
    object: entry.revision.object,
    uidTag: entry.revision.uidTag,
    device: phone.record.device,
    account: phone.account,
    time,
    learned: time + 5000,
    here: false,
  }]);
  assertEquals((await both.atHome()).token, token);
  // The Facade never says whose device it is, and has nothing left after Home has confirmed it.
  assertEquals((await listed(facade))[0].account, null);
  await facade.confirm();
  assertEquals(await listed(facade), []);
});

Deno.test('rule 6: the device can be removed by then', async () => {
  await using both = await pair();
  const entry = await refusedThere(both);
  await both.home.sql('DELETE FROM devices');
  await importRefused(both.home.store, [entry]);
  const [{ device, account }] = await listed(both.home);
  assertEquals([device, account], [both.phone.record.device, null]);
});

Deno.test('rule 6: what Home cannot verify goes to the unreadable edits, and apps see nothing of it', async () => {
  await using both = await pair();
  const { home } = both;
  const entry = await refusedThere(both);
  const { revision } = entry;
  const rev = (seq: number) => `${newId()}.${seq}`;
  const wrong = [
    { ...revision, time: revision.time + 1 },
    { ...revision, rev: rev(1) },
    { ...revision, rev: rev(2), collection: newId() },
    // A real version, but not a refused edit.
    (await both.home.held())[0],
  ].map((one) => ({ ...entry, revision: one }));
  const { token } = await both.atHome();
  await importRefused(home.store, wrong);
  await importRefused(home.store, wrong);
  assertEquals(await listed(home), []);
  assertEquals((await both.atHome()).token, token);
  await home.read((db) => {
    const places = `SELECT place, count(*) n FROM revisions
      WHERE place <> 'held' GROUP BY place`;
    assertEquals(rows(db, places), [{ place: 'quarantined', n: 3 }]);
    const reports = 'SELECT count(*) n FROM rejected WHERE reported = 1';
    assertEquals(row(db, reports), { n: 3 });
    const told = "SELECT 1 FROM log WHERE type = 'rejected'";
    assertEquals(rows(db, told), []);
  });
  const { sealed } = revision;
  const malformed = [
    { ...entry, device: 'x' },
    { ...entry, revision: { ...revision, sealed: '' } },
    { ...entry, revision: { ...revision, rev: 'x', sealed } },
  ];
  for (const one of malformed) {
    await assertRejects(() => importRefused(home.store, [one]), TypeError);
  }
  await assertRejects(
    () => importRefused(both.facade.store, []),
    Error,
    'Home',
  );
});

Deno.test('rule 6: Home keeps none that it knows, also from the same transaction', async () => {
  await using both = await pair();
  const { home, facade } = both;
  const entry = await refusedThere(both);
  const there = await both.atFacade();
  const arrive = (entries: RefusedEntry[], revisions: Revision[] = []) =>
    home.store.write(async (db) => {
      const all = await prepareRefused(home.store, db, entries, revisions);
      home.store.commit(() => applyRefused(db, all, 1));
      return all.map(({ verdict }) => verdict);
    });
  // The app tried again and it worked. That version comes in the same transaction.
  await there.put('x', event('u', 'lost'), {});
  const [version] = (await facade.held()).slice(-1);
  assertEquals(await arrive([entry], [version]), ['known']);
  // Two apps at two nodes lost the same.
  const here = await both.atHome();
  await keep(here, 'x', 'u', 'lost');
  assertEquals(await arrive([entry]), ['known']);
  await home.sql('DELETE FROM refused');
  // Two entries with the same text, and one of them twice.
  await keep(there, 'x', 'u', 'later');
  const [first] = await waiting(facade);
  await facade.sql("DELETE FROM log WHERE type = 'refused'");
  await keep(there, 'x', 'u', 'later');
  const [second] = await waiting(facade);
  assertEquals(await arrive([first, second]), ['new', 'known']);
  assertEquals(await arrive([first, first]), ['known', 'known']);
  assertEquals((await listed(home)).length, 1);
});

Deno.test('rule 6: one that was deleted at Home does not come back in a full exchange', async () => {
  await using both = await pair();
  const { home } = both;
  const entry = await refusedThere(both);
  await importRefused(home.store, [entry]);
  const { rev } = entry.revision;
  const [run, seq] = rev.split('.');
  // As the link does together with every page.
  await home.sql(
    'INSERT INTO peer_runs (run, processed) VALUES (?, ?)',
    run,
    Number(seq),
  );
  await home.store.write((db) =>
    Promise.resolve(home.store.commit(() => {
      deleteRefused(db, rev);
    }))
  );
  await importRefused(home.store, [entry]);
  assertEquals(await listed(home), []);
});

Deno.test('rule 8: one that arrives for a removed calendar is dropped', async () => {
  await using both = await pair();
  const { home, phone } = both;
  const entry = await refusedThere(both);
  await keep(await both.atHome(), 'x', 'u', 'lost at Home');
  await (await login(home, phone)).removeCollection('work');
  assertEquals(await listed(home), []);
  await importRefused(home.store, [entry]);
  assertEquals(await listed(home), []);
  const places = await home.read((db) =>
    rows(db, "SELECT 1 FROM revisions WHERE place = 'quarantined'")
  );
  assertEquals(places, []);
});
