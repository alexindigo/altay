import { assert, assertEquals, assertThrows } from '@std/assert';
import {
  createFile,
  isFull,
  isNewer,
  migrate,
  openReader,
  openWriter,
  row,
  rows,
  run,
  transaction,
} from '#altay/store/database.ts';
import { MIGRATIONS } from '#altay/store/schema.ts';
import { pragma, withPath } from './temporary.ts';

const TABLE = { id: 1, name: 'one', sql: 'CREATE TABLE t (a) STRICT' };
const GOOD = { ...TABLE, sql: 'CREATE TABLE t (a INTEGER) STRICT' };

Deno.test('the file is for its owner only, and an existing one stays', async () => {
  await withPath((path, dir) => {
    createFile(path);
    const db = openWriter(path);
    db.exec('CREATE TABLE t (a)');
    createFile(path);
    for (const { name } of Deno.readDirSync(dir)) {
      assertEquals(Deno.statSync(`${dir}/${name}`).mode! & 0o777, 0o600);
    }
    assertEquals(rows(db, 'SELECT * FROM t'), []);
    db.close();
  });
});

Deno.test('a writer is durable, checks references and wipes what it deletes', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    assertEquals(pragma(db, 'synchronous'), 2);
    assertEquals(pragma(db, 'foreign_keys'), 1);
    assertEquals(pragma(db, 'secure_delete'), 1);
    assertEquals(row(db, 'PRAGMA journal_mode'), { journal_mode: 'wal' });
    db.close();
  });
});

Deno.test('a transaction leaves nothing behind after an error', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    migrate(db, [GOOD], 5);
    assertEquals(run(db, 'INSERT INTO t VALUES (1), (2)'), 2);
    assertThrows(
      () =>
        transaction(db, () => {
          run(db, 'DELETE FROM t');
          throw new Error('stop');
        }),
      Error,
      'stop',
    );
    assertEquals(rows(db, 'SELECT a FROM t'), [{ a: 1 }, { a: 2 }]);
    assertEquals(transaction(db, () => run(db, 'DELETE FROM t')), 2);
    db.close();
  });
});

Deno.test('an error of the commit itself has a code, and leaves nothing behind', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    const child = `CREATE TABLE u (a REFERENCES t (a)
      DEFERRABLE INITIALLY DEFERRED)`;
    const tables = 'CREATE TABLE t (a INTEGER PRIMARY KEY)';
    migrate(db, [{ id: 1, name: 'one', sql: `${tables}; ${child}` }], 5);
    const error = assertThrows(() =>
      transaction(db, () => run(db, 'INSERT INTO u VALUES (1)'))
    );
    // SQLITE_CONSTRAINT_FOREIGNKEY. A full disk is told apart in the same way.
    assertEquals((error as Error & { errcode?: number }).errcode, 787);
    assertEquals(rows(db, 'SELECT * FROM u'), []);
    assert(!db.isTransaction);
    db.close();
  });
});

Deno.test('a reader cannot write', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    migrate(db, [GOOD], 5);
    const reader = openReader(path);
    assertThrows(() => run(reader, 'INSERT INTO t VALUES (1)'));
    reader.close();
    db.close();
  });
});

Deno.test('a full disk is told apart from other errors', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    migrate(db, [GOOD], 5);
    pragma(db, `max_page_count = ${pragma(db, 'page_count')}`);
    const fill = () => {
      for (let i = 0; i < 2000; i++) run(db, 'INSERT INTO t VALUES (?)', i);
    };
    const error = assertThrows(() => transaction(db, fill));
    assert(isFull(error));
    assertEquals(rows(db, 'SELECT a FROM t'), []);
    assert(!isFull(new Error('database or disk is full')));
    assert(!isFull(null));
    db.close();
  });
});

Deno.test('a migration runs once, and commits only together with its receipt', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    assert(!isNewer(db, [GOOD]));
    migrate(db, [GOOD], 5);
    migrate(db, [GOOD], 6);
    assertEquals(rows(db, 'SELECT * FROM migrations'), [
      { id: 1, name: 'one', time: 5 },
    ]);
    const broken = { id: 2, name: 'two', sql: 'CREATE TABLE u (a); nonsense' };
    assertThrows(() => migrate(db, [GOOD, broken], 7));
    assertEquals(rows(db, "SELECT 1 FROM sqlite_schema WHERE name = 'u'"), []);
    assertThrows(() => migrate(db, [], 8), Error, 'newer');
    assert(isNewer(db, []));
    assert(!isNewer(db, [GOOD, broken]));
    db.close();
  });
});

Deno.test('every migration has a number of its own, in their order', () => {
  const ids = MIGRATIONS.map(({ id }) => id);
  assertEquals([...new Set(ids)].sort((a, b) => a - b), ids);
});

Deno.test('a migration with a lower number that comes later still runs', async () => {
  await withPath((path) => {
    const db = openWriter(path);
    const later = { id: 4, name: 'four', sql: 'CREATE TABLE u (a) ' };
    migrate(db, [GOOD, later], 5);
    const between = { id: 2, name: 'two', sql: 'CREATE TABLE v (a)' };
    migrate(db, [GOOD, between, later], 6);
    const done = rows(db, 'SELECT id, time FROM migrations ORDER BY id');
    assertEquals(done, [
      { id: 1, time: 5 },
      { id: 2, time: 6 },
      { id: 4, time: 5 },
    ]);
    db.close();
  });
});
