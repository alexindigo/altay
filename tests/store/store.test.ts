import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from '@std/assert';
import {
  type Database,
  openWriter,
  row,
  rows,
  run,
} from '#altay/store/database.ts';
import { forgetDevice } from '#altay/store/access.ts';
import { nextPos, readNode } from '#altay/store/log.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import {
  StorageFullError,
  Store,
  type StoreOptions,
} from '#altay/store/store.ts';
import { single, TestNode } from './setup.ts';
import { pragma, withPath } from './temporary.ts';

const home = (path: string, more: Partial<StoreOptions> = {}) =>
  new Store({ path, role: 'home', reserve: null, ...more });

const count = (store: Store) =>
  store.write((db) => Promise.resolve(store.commit(() => nextPos(db))));

Deno.test('opening begins a run and a view, and goes on with the data', async () => {
  await withPath(async (path) => {
    const first = home(path);
    assertEquals(await count(first), 1);
    const { view } = first;
    await first.close();
    const second = home(path);
    assertNotEquals(second.view, view);
    await second.read((db) => {
      const runs = rows(db, 'SELECT * FROM runs ORDER BY first');
      assertEquals(runs, [
        { run: first.run, first: 1, last: 1 },
        { run: second.run, first: 2, last: 2 },
      ]);
      assertEquals(readNode(db).pos, 1);
      return Promise.resolve();
    });
    const old = second.view;
    second.newView();
    assertNotEquals(second.view, old);
    await second.close();
    assertThrows(() => home(path, { role: 'facade' }), Error, 'role');
  });
});

Deno.test('writes run one after the other, also after one that failed', async () => {
  await withPath(async (path) => {
    const store = home(path);
    const order: string[] = [];
    const slow = store.write(async () => {
      order.push('one');
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push('one ends');
      throw new Error('one');
    });
    const next = store.write(() => {
      order.push('two');
      return Promise.resolve();
    });
    await assertRejects(() => slow, Error, 'one');
    await next;
    assertEquals(order, ['one', 'one ends', 'two']);
    assertThrows(() => store.commit(() => 1), Error, 'not in a write');
    await store.close();
  });
});

Deno.test('a change that fails half way leaves nothing', async () => {
  await withPath(async (path) => {
    const store = home(path);
    await assertRejects(
      () =>
        store.write((db) =>
          Promise.resolve(store.commit(() => {
            nextPos(db);
            throw new Error('stop');
          }))
        ),
      Error,
      'stop',
    );
    assertEquals(await count(store), 1);
    await store.close();
  });
});

Deno.test('a read keeps its view, and does not wait for a write', async () => {
  await withPath(async (path) => {
    const store = home(path);
    const wait = Promise.withResolvers<void>();
    const writing = store.write(() => wait.promise);
    const pos = (db: Database) => Promise.resolve(readNode(db).pos);
    assertEquals(await store.read(pos), 0);
    wait.resolve();
    await writing;
    await store.read(async (db) => {
      assertEquals(await count(store), 1);
      assertEquals(await pos(db), 0);
      assertEquals(await store.read(pos), 1);
      assertEquals(store.look((now) => readNode(now).pos), 1);
      return null;
    });
    const { db, close } = store.openSnapshot();
    assertEquals(readNode(db).pos, 1);
    close();
    close();
    await store.close();
    assertThrows(() => store.openSnapshot(), Error, 'closed');
    await assertRejects(() => count(store), Error, 'closed');
    await store.close();
  });
});

Deno.test('every close waits until the store is closed', async () => {
  await withPath(async (path) => {
    const store = home(path);
    const wait = Promise.withResolvers<void>();
    const order: string[] = [];
    const writing = store.write(async (db) => {
      await wait.promise;
      order.push(readNode(db).role);
    });
    await Promise.resolve(); // The write has begun.
    const closing = [store.close(), store.close()].map((one) =>
      one.then(() => order.push('closed'))
    );
    const late = assertRejects(() => count(store), Error, 'closed');
    wait.resolve();
    await Promise.all([writing, late, ...closing]);
    assertEquals(order, ['home', 'closed', 'closed']);
  });
});

Deno.test('a reader that fails is closed, not lost or used again', async () => {
  await withPath(async (path) => {
    const store = home(path);
    const first = store.openSnapshot();
    run(first.db, 'COMMIT');
    assertThrows(() => first.close());
    assert(!first.db.isOpen);
    const second = store.openSnapshot();
    second.close();
    // It is idle now. A transaction that is still open keeps the next one from beginning.
    assert(second.db.isOpen);
    run(second.db, 'BEGIN');
    assertThrows(() => store.openSnapshot());
    assert(!second.db.isOpen);
    const third = store.openSnapshot();
    third.close();
    assert(third.db.isOpen);
    await store.close();
    assert(!third.db.isOpen);
  });
});

Deno.test('a process that was replaced by another cannot write', async () => {
  await withPath(async (path) => {
    const old = home(path);
    const next = home(path);
    await assertRejects(() => count(old), Error, 'replaced');
    assertEquals(await count(next), 1);
    await old.close();
    await next.close();
  });
});

/** Counts what it gives, and lets the database of `open` grow by that. */
class SmallDisk implements Reserve {
  steps = 0;
  given = 0;
  open: ((pages: number) => void) | null = null;

  refill(): boolean {
    return this.given === 0;
  }

  hasRoom(): boolean {
    return this.refill();
  }

  release(): boolean {
    if (this.steps === 0) return false;
    this.steps--;
    this.open?.(8 * ++this.given);
    return true;
  }
}

async function fullStore(path: string) {
  const disk = new SmallDisk();
  const store = home(path, { reserve: disk });
  await store.write((db) => {
    db.exec('CREATE TABLE t (a BLOB)');
    const pages = pragma(db, 'page_count');
    pragma(db, `max_page_count = ${pages}`);
    disk.open = (more) => pragma(db, `max_page_count = ${pages + more}`);
    return Promise.resolve();
  });
  const add = (urgent: boolean) =>
    store.write((db) =>
      Promise.resolve(store.commit(() => {
        run(db, 'INSERT INTO t VALUES (?)', new Uint8Array(40000));
        return row<{ n: number }>(db, 'SELECT count(*) n FROM t')!.n;
      }, { urgent }))
    );
  return { disk, store, add };
}

Deno.test('on a full disk only urgent changes may use the reserve', async () => {
  await withPath(async (path) => {
    const { disk, store, add } = await fullStore(path);
    disk.steps = 5;
    await assertRejects(() => add(false), StorageFullError);
    assertEquals(disk.given, 0);
    assertEquals(await add(true), 1);
    assert(disk.given > 0);
    // As long as the reserve is not whole again, nothing else may take what is left.
    disk.open!(1000);
    await assertRejects(() => add(false), StorageFullError);
    assertEquals(await add(true), 2);
    disk.given = 0;
    assertEquals(await add(false), 3);
    await store.close();
  });
});

Deno.test('when the reserve is used up, an urgent change fails as a whole', async () => {
  await withPath(async (path) => {
    const { disk, store, add } = await fullStore(path);
    disk.steps = 1;
    await assertRejects(() => add(true), StorageFullError);
    disk.open!(1000);
    assertEquals(await add(true), 1);
    await store.close();
  });
});

Deno.test('a real reserve lies beside the database', async () => {
  await withPath(async (path, dir) => {
    const store = new Store({ path, role: 'home' });
    assertEquals(Deno.statSync(`${path}-reserve`).size, 16 * 1024 * 1024);
    await store.close();
    for (const { name } of Deno.readDirSync(dir)) {
      assertEquals(Deno.statSync(`${dir}/${name}`).mode! & 0o777, 0o600);
    }
  });
});

Deno.test('a database of something else is left alone', async () => {
  await withPath((path) => {
    Deno.writeTextFileSync(
      path,
      'these are my notes, not a database'.repeat(99),
    );
    assertThrows(() => home(path));
    assertThrows(() => openWriter(path));
    assert(Deno.readTextFileSync(path).startsWith('these are my notes'));
  });
});

Deno.test('a commit tells its listeners, and a failed one does not', async () => {
  await using node = new TestNode();
  const { store } = node;
  let told = 0;
  const stop = store.onCommit(() => told++);
  const write = (change: () => void) =>
    store.write(() => Promise.resolve(store.commit(change)));
  await write(() => {});
  await assertRejects(() =>
    write(() => {
      throw new Error('no');
    })
  );
  assertEquals(told, 1);
  stop();
  await write(() => {});
  assertEquals(told, 1);
});

Deno.test('a listener that fails changes nothing for the write or the others', async () => {
  const reports: unknown[] = [];
  await using node = new TestNode({ report: (error) => reports.push(error) });
  const { store } = node;
  let told = 0;
  const error = new Error('listener');
  store.onCommit(() => {
    throw error;
  });
  store.onCommit(() => told++);
  const pos = await store.write((db) =>
    Promise.resolve(store.commit(() => nextPos(db)))
  );
  assertEquals([pos, told, reports], [1, 1, [error]]);
});

Deno.test('a commit at once does not wait for a write that prepares', async () => {
  await using node = new TestNode();
  const { store } = node;
  const [started, go] = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ];
  const slow = store.write(async () => {
    started.resolve();
    await go.promise;
    store.commit(() => {});
  });
  await started.promise;
  const count = (sql: string) => node.read((db) => rows(db, sql).length);
  try {
    store.commitNow((db) => {
      run(db, "INSERT INTO lost_devices VALUES ('now', 1)");
    });
    assertEquals(await count('SELECT 1 FROM lost_devices'), 1);
  } finally {
    go.resolve(); // or closing the store would wait for ever
    await slow;
  }
});

Deno.test('what was deleted leaves the write-ahead log once nobody reads it', async () => {
  await using node = new TestNode();
  const { store } = node;
  const size = () => Deno.statSync(`${node.path}-wal`).size;
  await node.sql("INSERT INTO lost_devices VALUES ('secret', 1)");
  await node.sql('DELETE FROM lost_devices');
  const { close } = store.openSnapshot();
  store.truncateLog();
  assertEquals(size() > 0, true, 'somebody still reads');
  close();
  assertEquals(size(), 0);
});

Deno.test('nothing of a removed device stays on the disk', async () => {
  const { node, phone } = await single();
  await using _ = node;
  const { device, keyring } = phone.record;
  const files = () =>
    [node.path, `${node.path}-wal`].map((path) =>
      new TextDecoder('latin1').decode(Deno.readFileSync(path))
    ).join('');
  assert(files().includes(keyring.slice(0, 200)));
  const reader = node.store.openSnapshot();
  await node.store.write((db) =>
    Promise.resolve(node.store.commit(() => forgetDevice(db, device)))
  );
  node.store.truncateLog();
  // Someone still reads the older view.
  assert(files().includes(keyring.slice(0, 200)));
  reader.close();
  assert(!files().includes(keyring.slice(0, 200)));
  assert(!files().includes(phone.record.verifier));
});
