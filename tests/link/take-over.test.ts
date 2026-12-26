// A full exchange after Home was restored, step by step, for what the random runs do not have: read-only
// access, a path that is taken, a record that does not open, and a collection that is lost.
import { assert, assertEquals, assertThrows } from '@std/assert';
import type { DeviceRecord, KeyringEntry } from '#altay/contract/revision.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import { rows, run } from '#altay/store/database.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import { LinkStore } from '#altay/store/link/link-store.ts';
import { setCollections } from './admin.ts';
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
  withCollections,
} from '../store/setup.ts';

const PEER = { url: 'https://facade:1', pin: 'pin', node: 'a'.repeat(26) };
const LIMITS = { bytes: 1e6, items: 2 };
const go = () => {};

type Lost = { unrecoverable: string[] };

/** Everything that Home and Facade do from `hello` on, without a network. */
async function exchange(
  home: TestNode,
  facade: TestNode,
): Promise<{ full: boolean; lost: Lost | null }> {
  const [h, f] = [home, facade].map(({ store }) =>
    new LinkStore(store, LIMITS)
  );
  const answer = await f.greet(h.state(), go);
  const { full, rollback } = await h.greeted(answer, answer.filled, go);
  if (!full) {
    await pull(h, f);
    await pull(f, h);
    return { full, lost: null };
  }
  let cursor: string | null = null;
  do {
    const page = f.all(cursor);
    await h.putAside(page, go);
    cursor = page.next;
  } while (cursor !== null);
  const result = await h.takeOver({ facade: answer.head, rollback }, go);
  if ('unrecoverable' in result) return { full, lost: result };
  for (const page of h.mergePages()) await f.putAside(page, go);
  await f.resume(result.merged, h.runs(), go);
  await h.resumed(answer.runs, go);
  return { full, lost: null };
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

Deno.test('pages can only be read after a take-over', async () => {
  await using home = new TestNode();
  const pages = new LinkStore(home.store).mergePages()[Symbol.iterator]();
  assertThrows(() => pages.next(), Error, 'nothing to merge');
});
