// A full exchange after Home was restored, step by step, for what the random runs do not have: read-only
// access, a path that is taken, a record that does not open, and a collection that is lost.
import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import type {
  ClearedMark,
  DeviceRecord,
  KeyringEntry,
} from '#altay/contract/revision.ts';
import { parseEtag } from '#altay/crypto/etag.ts';
import { newId } from '#altay/crypto/ids.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import { allCleared, clearConflictsBefore } from '#altay/store/cleared.ts';
import { rows, run } from '#altay/store/database.ts';
import { readNode, saltOf } from '#altay/store/log.ts';
import { listRefused } from '#altay/store/refused.ts';
import {
  readExchange,
  UnexpectedRollback,
} from '#altay/store/link/exchange.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { type Cuts, readCuts } from '#altay/store/link/peer.ts';
import type { FalseRemovals } from '#altay/store/link/take-over.ts';
import { beginReview } from '#altay/store/admin/restores.ts';
import { share, stopSharing } from '#altay/store/admin/collections.ts';
import { family, gadget, seenBy } from '../admin/family.ts';
import { removeCollection, setCollections } from './admin.ts';
import {
  addToHome,
  Clock,
  event,
  newEntry,
  newPhone,
  open,
  type Phone,
  requireConsistent,
  shownIn,
  TestNode,
  USER,
  withCollections,
} from '../store/setup.ts';

const PEER = { url: 'https://facade:1', pin: 'pin', node: 'a'.repeat(26) };
const LIMITS = { bytes: 1e6, items: 2 };
const go = () => {};
const NONE: FalseRemovals = { devices: [], collections: [], cleared: [] };

type Lost = { unrecoverable: string[] };

/** Everything that Home and Facade do from `hello` on, without a network. */
async function exchange(
  home: TestNode,
  facade: TestNode,
  stopAfter?: 'hello' | 'merged',
): Promise<
  { full: boolean; lost: Lost | null; wrong?: FalseRemovals }
> {
  const [h, f] = [home, facade].map(({ store }) =>
    new LinkStore(store, LIMITS)
  );
  const answer = await f.greet(h.state(), go);
  const { full, rollback, restored } = await h.greeted(
    answer,
    answer.filled,
    go,
  );
  if (!full) {
    await pull(h, f);
    await pull(f, h);
    await h.confirm(f.processed(), go);
    return { full, lost: null };
  }
  if (stopAfter === 'hello') return { full, lost: null };
  let cursor: string | null = null;
  do {
    const page = f.all(cursor);
    await h.putAside(page, go);
    cursor = page.next;
  } while (cursor !== null);
  const from = { facade: answer.head, rollback, restored };
  const result = await h.takeOver(from, go);
  if ('unrecoverable' in result) return { full, lost: result };
  const { falseRemovals: wrong } = result;
  if (stopAfter === 'merged') return { full, lost: null, wrong };
  for (const page of h.mergePages()) await f.putAside(page, go);
  await f.resume(result.merged, h.runs(), h.salt(), go);
  await h.resumed(answer.runs, go);
  return { full, lost: null, wrong };
}

async function pull(to: LinkStore, from: LinkStore): Promise<void> {
  while (true) {
    const after = to.processed();
    await from.confirm(after, go);
    const page = from.outgoing(after);
    if (page === 'full-needed') throw new Error('the log is gone');
    await to.apply(page, after, go);
    if (page.through === page.head) return;
  }
}

type Both = { home: TestNode; facade: TestNode; clock: Clock; dir: string };

/** Paired nodes and a folder for backups of Home. */
async function withBoth(work: (both: Both) => Promise<void>): Promise<void> {
  const dir = Deno.makeTempDirSync();
  const clock = new Clock();
  const both: Both = {
    dir,
    clock,
    home: new TestNode({ clock }),
    facade: new TestNode({ clock, role: 'facade' }),
  };
  try {
    new StoredPairing(both.facade.store).write({
      secret: null,
      peer: { pin: 'pin', node: PEER.node },
    });
    await new LinkStore(both.home.store).pair(PEER);
    await work(both);
    await requireConsistent(both.home);
    await requireConsistent(both.facade);
  } finally {
    await both.home[Symbol.asyncDispose]();
    await both.facade[Symbol.asyncDispose]();
    Deno.removeSync(dir, { recursive: true });
  }
}

function copy(from: string, to: string): void {
  Deno.mkdirSync(to, { recursive: true });
  for (const name of ['altay.sqlite', 'altay.sqlite-wal']) {
    Deno.copyFileSync(`${from}/${name}`, `${to}/${name}`);
  }
}

/** Runs `lost` on Home, and then puts back the files of before. */
async function rollBack(both: Both, lost: () => Promise<void>): Promise<void> {
  const backup = `${both.dir}/${crypto.randomUUID()}`;
  copy(both.home.dir, backup);
  await lost();
  await both.home[Symbol.asyncDispose]();
  both.home = new TestNode({ clock: both.clock, dir: backup });
  await beginReview(both.home.store, null);
}

const recordOf = (node: TestNode, { record }: Phone) =>
  node.read((db) =>
    rows<DeviceRecord>(
      db,
      'SELECT * FROM devices WHERE device = ?',
      record.device,
    )[0]
  );

async function entriesOf(
  node: TestNode,
  phone: Phone,
): Promise<KeyringEntry[]> {
  const record = await recordOf(node, phone);
  return (await openKeyring(phone.unlock, record)).collections;
}

const accessAt = async (node: TestNode, phone: Phone) =>
  Object.fromEntries(
    (await entriesOf(node, phone)).map(({ path, access }) => [path, access]),
  );

Deno.test('after a rollback the lower access counts, and every difference is listed', async () => {
  await withBoth(async (both) => {
    const [a, b, c] = [newEntry('a'), newEntry('b', 'read'), newEntry('c')];
    const phone = await newPhone([a, b, c]);
    await addToHome(both.home, [a, b, c], [phone]);
    assertEquals(await exchange(both.home, both.facade), {
      full: true,
      lost: null,
      wrong: NONE,
    });
    await rollBack(both, async () => {
      await setCollections(both.home.store, phone.account, [
        { ...a, access: 'read' },
        { ...b, access: 'write' },
      ]);
      await exchange(both.home, both.facade);
    });
    await exchange(both.home, both.facade);
    const access = { a: 'read', b: 'read' } as const;
    assertEquals(await accessAt(both.home, phone), access);
    assertEquals(await accessAt(both.facade, phone), access);
    assertEquals((await recordOf(both.home, phone)).version, 3);
    type Row = Record<'home' | 'facade' | 'result', string | null> & {
      collection: string;
    };
    const listed = await both.home.read((db) =>
      rows<Row>(db, 'SELECT * FROM access_differences')
    );
    const names = new Map([a, b, c].map(({ id, path }) => [id, path]));
    assertEquals(
      listed.map((one) => [
        names.get(one.collection),
        one.home,
        one.facade,
        one.result,
      ]).sort(),
      [
        ['a', 'write', 'read', 'read'],
        ['b', 'read', 'write', 'read'],
        ['c', 'write', null, null],
      ],
    );
    assertEquals((await exchange(both.home, both.facade)).full, false);
  });
});

Deno.test('a Facade gets the salt with its first full exchange, and a restored Home sends the same one', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('a');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    const salt = both.home.store.look(saltOf);
    const isSignedIn = async () => {
      for (const { store, vault } of [both.home, both.facade]) {
        assertEquals(store.look(saltOf), salt);
        assert(await vault.unlock(USER, phone.password) !== null);
      }
    };
    assertEquals(both.facade.store.look(saltOf), null);
    await exchange(both.home, both.facade);
    await isSignedIn();
    await rollBack(both, async () => {
      await setCollections(both.home.store, phone.account, [
        { ...entry, access: 'read' },
      ]);
      await exchange(both.home, both.facade);
    });
    assertEquals((await exchange(both.home, both.facade)).full, true);
    await isSignedIn();
  });
});

Deno.test('access is decided once: what the admin gives afterwards stands', async () => {
  await withBoth(async (both) => {
    const [a, b] = [newEntry('a'), newEntry('b')];
    const phone = await newPhone([a, b]);
    await addToHome(both.home, [a, b], [phone]);
    await exchange(both.home, both.facade);
    const { account } = phone;
    await rollBack(both, async () => {
      await setCollections(both.home.store, account, [a]);
      await exchange(both.home, both.facade);
    });
    await exchange(both.home, both.facade, 'merged');
    assertEquals(await accessAt(both.home, phone), { a: 'write' });
    await setCollections(both.home.store, account, [a, b]);
    assertEquals((await exchange(both.home, both.facade)).full, true);
    const access = { a: 'write', b: 'write' } as const;
    assertEquals(await accessAt(both.home, phone), access);
    assertEquals(await accessAt(both.facade, phone), access);
  });
});

Deno.test('a recovered calendar whose path is taken gets another one', async () => {
  await withBoth(async (both) => {
    const [first, lost, again] = ['first', 'party', 'party'].map((path) =>
      newEntry(path)
    );
    const phone = await newPhone([first]);
    await addToHome(both.home, [first], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      const next = await withCollections(phone, [first, lost]);
      await addToHome(both.home, [lost], [next]);
      await (await open(both.home, phone, 'party')).put('x', event('u'), {});
      await exchange(both.home, both.facade);
    });
    const next = await withCollections(phone, [first, again]);
    await addToHome(both.home, [again], [next]);
    await exchange(both.home, both.facade);
    const entries = await entriesOf(both.facade, phone);
    const found = entries.find(({ id }) => id === lost.id)!;
    assert(/^party-[a-z2-7]{8}$/.test(found.path), found.path);
    for (const node of [both.home, both.facade]) {
      const calendar = await open(node, phone, found.path);
      assertEquals(Object.keys(await shownIn(calendar)), ['x']);
    }
  });
});

Deno.test('a record that does not open can only take access away', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      await (await open(both.home, phone, 'work')).put('x', event('u'), {});
      await exchange(both.home, both.facade);
    });
    await both.facade.sql(
      'UPDATE devices SET version = 7, verifier = verifier',
    );
    await exchange(both.home, both.facade);
    assertEquals(await accessAt(both.home, phone), {});
    assertEquals((await recordOf(both.home, phone)).version, 8);
    assertEquals(await accessAt(both.facade, phone), {});
  });
});

Deno.test('a calendar that nobody can open stops Home, until the admin gives it up', async () => {
  await withBoth(async (both) => {
    const [kept, lost] = [newEntry('kept'), newEntry('lost')];
    const phone = await newPhone([kept]);
    await addToHome(both.home, [kept], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      // Only a device that Home will not know has the new calendar.
      await addToHome(both.home, [lost], [await newPhone([lost])]);
      await exchange(both.home, both.facade);
    });
    const { head } = new LinkStore(both.home.store).state();
    const stopped = await exchange(both.home, both.facade);
    assertEquals(stopped.lost, { unrecoverable: [lost.id] });
    assertEquals(new LinkStore(both.home.store).head(), head);
    await new LinkStore(both.home.store).giveUp([lost.id]);
    assertEquals((await exchange(both.home, both.facade)).lost, null);
    const devices = (node: TestNode) =>
      node.read((db) => rows(db, 'SELECT device FROM devices').length);
    assertEquals([await devices(both.home), await devices(both.facade)], [
      1,
      1,
    ]);
    const gone = await both.home.read((db) =>
      rows(db, 'SELECT 1 FROM lost_devices').length
    );
    assertEquals(gone, 1);
    assertEquals(await both.facade.held(lost.id), []);
  });
});

Deno.test('Home takes nothing but edits from the log of a Facade', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    const { device } = phone.record;
    await both.facade.store.write(() =>
      Promise.resolve(both.facade.store.commit(() => {}))
    );
    await both.facade.store.write((db) =>
      Promise.resolve(both.facade.store.commit(() => {
        const { seq } = rows<{ seq: number }>(db, 'SELECT seq FROM node')[0];
        const data = JSON.stringify({ device });
        run(
          db,
          'INSERT INTO log VALUES (?, ?, ?, NULL, ?)',
          seq + 1,
          both.facade.store.run,
          'device-removed',
          data,
        );
        run(db, 'UPDATE node SET seq = seq + 1');
        run(db, 'UPDATE runs SET last = last + 1');
      }))
    );
    await exchange(both.home, both.facade);
    assert(await recordOf(both.home, phone) !== undefined);
  });
});

Deno.test('what a restore took away stays away after the next change by the admin', async () => {
  await withBoth(async (both) => {
    await both.home[Symbol.asyncDispose]();
    const { node, jun, shared } = await family({ clock: both.clock });
    both.home = node;
    await new LinkStore(node.store).pair(PEER);
    await share(node.store, shared, jun, 'write');
    const phone = await gadget(node, jun, 'jun');
    await exchange(both.home, both.facade);
    const own = { "Jun's calendar": 'write', "Jun's contacts": 'write' };
    const everything = { ...own, Family: 'write' };
    assertEquals(await seenBy(both.facade, phone), everything);
    await rollBack(both, async () => {
      await stopSharing(both.home.store, shared, jun);
      await exchange(both.home, both.facade);
    });
    assertEquals(await seenBy(both.home, phone), everything, 'the old state');
    await exchange(both.home, both.facade);
    assertEquals(await seenBy(both.home, phone), own);
    // The change has nothing to do with the calendar in doubt.
    const later = await gadget(both.home, jun, 'jun');
    await exchange(both.home, both.facade);
    for (const at of [both.home, both.facade]) {
      assertEquals(await seenBy(at, phone), own);
      assertEquals(await seenBy(at, later), own);
    }
    // What the admin gives again on purpose is given.
    await share(both.home.store, shared, jun, 'read');
    await exchange(both.home, both.facade);
    const again = { ...own, Family: 'read' };
    assertEquals(await seenBy(both.facade, phone), again);
  });
});

Deno.test('what Home knew counts from this rollback, not from the first one', async () => {
  await withBoth(async (both) => {
    const [a, b] = [newEntry('a'), newEntry('b')];
    const phone = await newPhone([a]);
    await addToHome(both.home, [a], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      await (await open(both.home, phone, 'a')).put('x', event('u'), {});
      await exchange(both.home, both.facade);
    });
    // Home notices the first rollback, and only then makes the calendar.
    await exchange(both.home, both.facade, 'hello');
    await addToHome(both.home, [b], [await withCollections(phone, [a, b])]);
    await rollBack(both, async () => {
      await exchange(both.home, both.facade);
    });
    await setCollections(both.home.store, phone.account, [a]);
    await exchange(both.home, both.facade);
    assertEquals(await accessAt(both.home, phone), { a: 'write' });
    assertEquals(await accessAt(both.facade, phone), { a: 'write' });
  });
});

Deno.test('an edit in a removed calendar still reaches the history of Home', async () => {
  await withBoth(async (both) => {
    const [kept, gone] = [newEntry('kept'), newEntry('gone')];
    const phone = await newPhone([kept, gone]);
    await addToHome(both.home, [kept, gone], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      await (await open(both.facade, phone, 'gone')).put('x', event('u'), {});
      await removeCollection(both.home.store, gone.id);
      const [h, f] = [both.home, both.facade]
        .map(({ store }) => new LinkStore(store, LIMITS));
      await pull(f, h); // Home has not asked for the edit yet
    });
    assertEquals(await both.facade.held(gone.id), []);
    await exchange(both.home, both.facade);
    const archived = (node: TestNode) =>
      node.read((db) =>
        rows(
          db,
          "SELECT 1 FROM revisions WHERE kind = 'item' AND place = 'removed'",
        ).length
      );
    assertEquals(await archived(both.home), 1);
    const [h, f] = [both.home, both.facade]
      .map(({ store }) => new LinkStore(store, LIMITS));
    await pull(h, f);
    await f.confirm(h.processed(), go);
    assertEquals(await archived(both.facade), 0, 'only the log needed it');
  });
});

Deno.test('a calendar whose removal Home has lost leaves every record', async () => {
  await withBoth(async (both) => {
    const [kept, gone] = [newEntry('kept'), newEntry('gone')];
    const phone = await newPhone([kept, gone]);
    await addToHome(both.home, [kept, gone], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      await removeCollection(both.home.store, gone.id);
      await exchange(both.home, both.facade);
    });
    await exchange(both.home, both.facade);
    for (const node of [both.home, both.facade]) {
      assertEquals(await accessAt(node, phone), { kept: 'write' });
    }
  });
});

Deno.test('after `merged` a phone of Home does not get older data from the Facade', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    await rollBack(both, async () => {
      await (await open(both.home, phone, 'work')).put('x', event('u'), {});
      await exchange(both.home, both.facade);
    });
    await exchange(both.home, both.facade, 'merged');
    const { token } = await open(both.home, phone, 'work');
    const there = await open(both.facade, phone, 'work');
    assertEquals((await there.changes(token)).kind, 'behind');
    await exchange(both.home, both.facade);
    assertEquals((await there.changes(token)).kind, 'invalid-token');
  });
});

Deno.test('nobody waits for a position of a Facade that is gone', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    await (await open(both.facade, phone, 'work')).put('x', event('u'), {});
    await exchange(both.home, both.facade);
    // The admin pairs a new one.
    await both.facade[Symbol.asyncDispose]();
    both.facade = new TestNode({ clock: both.clock, role: 'facade' });
    new StoredPairing(both.facade.store).write({
      secret: null,
      peer: { pin: 'pin', node: PEER.node },
    });
    const home = new LinkStore(both.home.store);
    await home.unpair();
    await home.pair(PEER);
    await exchange(both.home, both.facade);
    const { token } = await open(both.home, phone, 'work');
    const there = await open(both.facade, phone, 'work');
    // The link is down, but there is nothing that this Facade does not have.
    assertEquals((await there.changes(token)).kind, 'invalid-token');
    assertEquals(Object.keys(await shownIn(there)), ['x']);
  });
});

Deno.test('a new hello throws away what was put aside', async () => {
  await withBoth(async (both) => {
    const home = new LinkStore(both.home.store);
    const facade = new LinkStore(both.facade.store);
    await home.putAside(facade.all(null), go);
    await exchange(both.home, both.facade, 'hello');
    const aside = await both.home.read((db) => rows(db, 'SELECT 1 FROM aside'));
    assertEquals(aside, []);
  });
});

Deno.test('a full exchange tells the Facade everything that Home refused', async () => {
  await withBoth(async (both) => {
    const rev = `${newId()}.5`;
    await both.home.sql(
      'INSERT INTO rejected (rev, reported) VALUES (?, 1)',
      rev,
    );
    await exchange(both.home, both.facade);
    const told = await both.facade.read((db) =>
      rows<{ rev: string }>(db, 'SELECT rev FROM rejected')
    );
    assertEquals(told.map((one) => one.rev), [rev]);
  });
});

Deno.test('edits that got 412 at the Facade come to Home, by the log or a full exchange', async () => {
  for (const full of [false, true]) {
    await withBoth(async (both) => {
      const entry = newEntry('work');
      const phone = await newPhone([entry]);
      await addToHome(both.home, [entry], [phone]);
      await exchange(both.home, both.facade);
      const keep = async () => {
        const there = await open(both.facade, phone, 'work');
        for (const text of ['1', '2', '3']) {
          const kept = await there.keepRefused('x', event('u', text));
          assertEquals(kept.kind, 'kept');
        }
      };
      if (full) {
        await rollBack(both, async () => {
          await (await open(both.home, phone, 'work')).put('y', event('v'), {});
          await exchange(both.home, both.facade);
          await keep();
        });
      } else await keep();
      const before = await shownIn(await open(both.facade, phone, 'work'));
      assertEquals((await exchange(both.home, both.facade)).full, full);
      if (full) await exchange(both.home, both.facade);
      const listed = await both.home.read((db) => listRefused(db));
      assertEquals(listed.map(({ device, here }) => [device, here]), [
        [phone.record.device, false],
        [phone.record.device, false],
        [phone.record.device, false],
      ]);
      assertEquals(listed[0].account, phone.account);
      const here = await open(both.home, phone, 'work');
      assertEquals(await shownIn(here), before, 'apps see no difference');
      await new LinkStore(both.facade.store)
        .confirm(new LinkStore(both.home.store).processed(), go);
      const left = await both.facade.read((db) => listRefused(db));
      assertEquals(left, [], 'the Facade deletes what Home has');
    });
  }
});

/** Both nodes change an event, and everything is exchanged. Returns the version that loses. */
async function conflictOf(
  both: Both,
  phone: Phone,
  name: string,
): Promise<string> {
  await (await open(both.home, phone, 'work')).put(name, event(name), {});
  await exchange(both.home, both.facade);
  both.clock.tick(1000);
  const lost = await (await open(both.facade, phone, 'work'))
    .put(name, event(name), {});
  both.clock.tick(1000);
  await (await open(both.home, phone, 'work')).put(name, event(name), {});
  await exchange(both.home, both.facade);
  await exchange(both.home, both.facade);
  assert(lost.kind === 'ok');
  return parseEtag(lost.etag!)!.rev;
}

/** Home deletes every conflict that it may delete. */
async function clearAll({ store }: TestNode): Promise<number> {
  return await store.write((db) =>
    Promise.resolve(store.commit(
      () => clearConflictsBefore(store, db, store.clock() + 1),
      { urgent: true },
    ))
  );
}

const marksAt = (node: TestNode): Promise<ClearedMark[]> =>
  node.read((db) => [...allCleared(db)]);

const revsAt = async (node: TestNode, id: string): Promise<string[]> =>
  (await node.held(id)).map(({ rev }) => rev);

/** Three conflicts in one calendar, which both nodes know. */
async function withConflicts(
  work: (both: Both, phone: Phone, id: string, lost: string[]) => Promise<void>,
): Promise<void> {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    const lost: string[] = [];
    for (const name of ['x', 'y', 'z']) {
      lost.push(await conflictOf(both, phone, name));
    }
    await work(both, phone, entry.id, lost);
  });
}

Deno.test('a deleted conflict goes from the Facade too, and no token changes', async () => {
  await withConflicts(async (both, phone, id, lost) => {
    const token = async () => (await open(both.facade, phone, 'work')).token;
    const before = await token();
    assertEquals(await clearAll(both.home), 3);
    assertEquals((await exchange(both.home, both.facade)).full, false);
    assertEquals(await marksAt(both.facade), await marksAt(both.home));
    assertEquals((await marksAt(both.home)).map(({ rev }) => rev), lost.sort());
    for (const rev of await revsAt(both.facade, id)) {
      assert(!lost.includes(rev));
    }
    assertEquals(await token(), before);
  });
});

Deno.test('a winner and the deleted conflict on one page are one change for apps', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    const there = await open(both.facade, phone, 'work');
    await there.put('x', event('u', 'lost'), {});
    both.clock.tick(1000);
    await (await open(both.home, phone, 'work')).put('x', event('u'), {});
    const [h, f] = [both.home, both.facade]
      .map(({ store }) => new LinkStore(store, LIMITS));
    await pull(h, f);
    assertEquals(await clearAll(both.home), 1);
    const { token } = await open(both.facade, phone, 'work');
    await pull(f, h);
    assertEquals((await marksAt(both.facade)).length, 1);
    // In the other order the name would be gone for a moment, and the app would have to list everything.
    const changes = await there.changes(token);
    assert(changes.kind === 'ok');
    assertEquals(changes.changed.map(({ name }) => name), ['x']);
  });
});

Deno.test('after a restore Home takes the marks of the Facade, over several pages', async () => {
  await withConflicts(async (both, _phone, id, lost) => {
    await rollBack(both, async () => {
      await clearAll(both.home);
      await exchange(both.home, both.facade);
    });
    const marks = await marksAt(both.facade);
    assertEquals([marks.length, await marksAt(both.home)], [3, []]);
    for (const { replaces } of marks) assertEquals(replaces.length, 1);
    for (const rev of lost) assert((await revsAt(both.home, id)).includes(rev));
    // The exchange stops. Home has everything of it by then, so the next one asks nothing and believes nothing new.
    const first = await exchange(both.home, both.facade, 'merged');
    assertEquals([first.full, first.wrong], [true, NONE]);
    const [h, f] = [both.home, both.facade]
      .map(({ store }) => new LinkStore(store));
    const theirs = await f.greet(h.state(), go);
    const { full, rollback, restored } = await h.greeted(theirs, true, go);
    assertEquals([full, rollback, restored], [true, null, false]);
    assertEquals((await exchange(both.home, both.facade)).wrong, NONE);
    for (const node of [both.home, both.facade]) {
      assertEquals(await marksAt(node), marks);
      for (const rev of await revsAt(node, id)) assert(!lost.includes(rev));
    }
  });
});

Deno.test('in `all` the marks are last, and each page goes on after the one before', async () => {
  await withConflicts(async (both) => {
    await clearAll(both.home);
    await exchange(both.home, both.facade);
    const link = new LinkStore(both.facade.store, { bytes: 1e6, items: 1 });
    const revisions: string[] = [];
    const marks: ClearedMark[] = [];
    let cursor: string | null = null;
    do {
      const page = link.all(cursor);
      revisions.push(...page.revisions.map(({ rev }) => rev));
      marks.push(...page.removed.cleared);
      // When the clean-up takes a revision away meanwhile, what it replaced is in a mark by then.
      if (page.revisions.length > 0) assertEquals(marks, []);
      cursor = page.next;
    } while (cursor !== null);
    assertEquals(revisions.length, new Set(revisions).size);
    assertEquals(revisions.length, (await both.facade.held()).length);
    assertEquals(marks, await marksAt(both.facade));
  });
});

Deno.test('`all` ends with what was there at its first page, unless something of that was cleaned up meanwhile', async () => {
  for (const isCleaned of [false, true]) {
    await withBoth(async (both) => {
      const entry = newEntry('work');
      const phone = await newPhone([entry]);
      await addToHome(both.home, [entry], [phone]);
      await exchange(both.home, both.facade);
      const calendar = await open(both.facade, phone, 'work');
      for (const name of ['a', 'b', 'c']) {
        await calendar.put(name, event(name), {});
      }
      const link = new LinkStore(both.facade.store, { bytes: 1e6, items: 1 });
      const before = await both.facade.held();
      const got: string[] = [];
      let cursor: string | null = null;
      let count = 0;
      do {
        const page = link.all(cursor);
        got.push(...page.revisions.map(({ rev }) => rev));
        cursor = page.next;
        if (count++ >= 5) continue;
        // Somebody saves with each page, faster than the line.
        await calendar.put(`later${count}`, event(`later${count}`), {});
        if (count === 1) await calendar.put('c', event('c', 'new'), {});
        if (count === 2 && isCleaned) {
          const { rev } = before.at(-1)!;
          for (const table of ['replaces', 'log', 'revisions']) {
            await both.facade.sql(`DELETE FROM ${table} WHERE rev = ?`, rev);
          }
        }
      } while (cursor !== null);
      const all = (await both.facade.held()).map(({ rev }) => rev);
      const old = before.map(({ rev }) => rev);
      // What took its place must not be missing then.
      assertEquals(got.sort(), (isCleaned ? all : old).sort());
    });
  }
});

Deno.test('a new Facade gets every mark, and Home believes none that it did not make', async () => {
  await withConflicts(async (both, phone, id, lost) => {
    await clearAll(both.home);
    await exchange(both.home, both.facade);
    await both.facade[Symbol.asyncDispose]();
    both.facade = new TestNode({ clock: both.clock, role: 'facade' });
    new StoredPairing(both.facade.store).write({
      secret: null,
      peer: { pin: 'pin', node: PEER.node },
    });
    const home = new LinkStore(both.home.store);
    await home.unpair();
    await home.pair(PEER);
    await exchange(both.home, both.facade);
    const marks = await marksAt(both.home);
    assertEquals(await marksAt(both.facade), marks);
    const shown = await shownIn(await open(both.home, phone, 'work'));
    const held = await revsAt(both.home, id);
    // Somebody controls the Facade: a mark of its own, and a longer list of a true one.
    const [victim] = held.filter((rev) => !lost.includes(rev));
    const wrong = { collection: id, rev: victim, replaces: [] };
    await both.facade.sql('UPDATE node SET filled = 0');
    await both.facade.sql(
      "INSERT INTO cleared VALUES (?, ?, 'AAAAAAAAAAAA')",
      victim,
      id,
    );
    await both.facade.sql(
      'INSERT INTO cleared_marks SELECT collection, mark, ?, 0 FROM revisions WHERE rev = ?',
      marks[0].rev,
      victim,
    );
    const { full, wrong: told } = await exchange(
      both.home,
      both.facade,
      'merged',
    );
    assertEquals([full, told], [true, { ...NONE, cleared: [wrong] }]);
    assertEquals(await marksAt(both.home), marks);
    assertEquals(await revsAt(both.home, id), held);
    assertEquals(await shownIn(await open(both.home, phone, 'work')), shown);
    // The changes by hand left the Facade itself in no consistent state.
    await both.facade.sql('DELETE FROM cleared WHERE rev = ?', victim);
    await both.facade.sql(
      'DELETE FROM cleared_marks WHERE mark = (SELECT mark FROM revisions WHERE rev = ?)',
      victim,
    );
  });
});

Deno.test('Home takes no deleted conflict from the log of a Facade', async () => {
  await withConflicts(async (both, _phone, id) => {
    const held = await revsAt(both.home, id);
    const from = new LinkStore(both.home.store);
    const at = `${both.facade.store.run}.1000`;
    const mark = { collection: id, rev: held[0], replaces: [] };
    const entries = [{ at, type: 'cleared' as const, ...mark }];
    await from.apply({ entries, through: at }, from.processed(), go);
    assertEquals(await marksAt(both.home), []);
    assertEquals(await revsAt(both.home, id), held);
  });
});

type Memory = Cuts & { seq: number };

/** The machine of this node goes on from a snapshot with its memory: the same run, from an earlier position. */
async function forget(
  node: TestNode,
  { seq, processed, confirmed, pruned }: Memory,
): Promise<void> {
  await node.sql('DELETE FROM log WHERE seq > ?', seq);
  await node.sql(
    `DELETE FROM objects WHERE shown IN
       (SELECT rev FROM revisions WHERE CAST(substr(rev, 28) AS INTEGER) > ?
          AND substr(rev, 1, 26) = ?)`,
    seq,
    node.store.run,
  );
  await node.sql(
    `DELETE FROM revisions WHERE CAST(substr(rev, 28) AS INTEGER) > ?
       AND substr(rev, 1, 26) = ?`,
    seq,
    node.store.run,
  );
  await node.sql('UPDATE runs SET last = ? WHERE run = ?', seq, node.store.run);
  await node.sql(
    `UPDATE node SET seq = ?, pruned = ?, processed = nullif(?, ''),
       confirmed = nullif(?, '')`,
    seq,
    pruned,
    processed ?? '',
    confirmed ?? '',
  );
}

for (const role of ['home', 'facade'] as const) {
  Deno.test(`a snapshot with the memory of ${role} goes on with a new run`, async () => {
    await withBoth(async (both) => {
      const entry = newEntry('work');
      const phone = await newPhone([entry]);
      await addToHome(both.home, [entry], [phone]);
      await exchange(both.home, both.facade);
      const node = both[role];
      const { run } = node.store;
      const then = await node.read((db) =>
        Promise.resolve({ ...readCuts(db), seq: readNode(db).seq })
      );
      for (const name of ['a', 'b', 'c']) {
        await (await open(node, phone, 'work')).put(name, event(name), {});
      }
      await exchange(both.home, both.facade);
      await forget(node, then);
      if (role === 'home') {
        await beginReview(node.store, null);
        // Home has told its positions already, so it has to begin again.
        const [h, f] = [both.home, both.facade]
          .map(({ store }) => new LinkStore(store, LIMITS));
        const theirs = await f.greet(h.state(), go);
        await h.greeted(theirs, true, go);
      }
      assertEquals((await exchange(both.home, both.facade)).lost, null);
      assert(node.store.run !== run);
      const names = ['a', 'b', 'c', 'd', 'e', 'f'];
      for (const name of names.slice(3)) {
        await (await open(node, phone, 'work')).put(name, event(name), {});
      }
      await exchange(both.home, both.facade);
      for (const one of [both.home, both.facade]) {
        assertEquals(
          Object.keys(await shownIn(await open(one, phone, 'work'))).sort(),
          names,
        );
      }
    });
  });
}

Deno.test('a new run that could not begin with the question is tried again', async () => {
  await withBoth(async (both) => {
    const entry = newEntry('work');
    const phone = await newPhone([entry]);
    await addToHome(both.home, [entry], [phone]);
    await exchange(both.home, both.facade);
    const { store } = both.home;
    const { run } = store;
    const then = await both.home.read((db) =>
      Promise.resolve({ ...readCuts(db), seq: readNode(db).seq })
    );
    await (await open(both.home, phone, 'work')).put('a', event('a'), {});
    await exchange(both.home, both.facade);
    await forget(both.home, then);
    const [h, f] = [both.home, both.facade]
      .map(({ store }) => new LinkStore(store, LIMITS));
    const hello = async () => {
      const theirs = await f.greet(h.state(), go);
      await assertRejects(() => h.greeted(theirs, true, go));
    };
    const { beginRun } = store;
    store.beginRun = () => {
      throw new StorageFullError();
    };
    await hello();
    assertEquals(store.run, run);
    store.beginRun = beginRun;
    await hello();
    const next = store.run;
    assert(next !== run);
    assert(
      await both.home.read((db) => Promise.resolve(readExchange(db).asked)),
    );
    // Asked again and again, it stays, also when somebody names the new run too.
    await hello();
    const theirs = await f.greet(h.state(), go);
    const lie = { ...theirs, processed: `${next}.${2 ** 40}` };
    await assertRejects(() => h.greeted(lie, true, go), UnexpectedRollback);
    assertEquals(store.run, next);
    // The snapshot can have an open question in it.
    await beginReview(store, null);
    await exchange(both.home, both.facade);
  });
});

Deno.test('a snapshot with an open question in it also begins a new run', async () => {
  await using home = new TestNode();
  await new LinkStore(home.store).pair(PEER);
  await home.sql('UPDATE exchange SET asked = 1');
  const { run } = home.store;
  const link = new LinkStore(home.store);
  const state = { ...link.state(), processed: `${run}.1000` };
  await assertRejects(() => link.greeted(state, true, go), UnexpectedRollback);
  assert(home.store.run !== run);
});

Deno.test('pages can only be read after a take-over', async () => {
  await using home = new TestNode();
  const pages = new LinkStore(home.store).mergePages()[Symbol.iterator]();
  assertThrows(() => pages.next(), Error, 'nothing to merge');
});
