import { assert, assertEquals, assertThrows } from '@std/assert';
import { formatPosition, newId } from '#altay/crypto/ids.ts';
import {
  type Database,
  migrate,
  openWriter,
  rows,
  run as change,
} from '#altay/store/database.ts';
import {
  appendEntries,
  contains,
  createNode,
  currentRun,
  hasProcessed,
  latestOf,
  nextPos,
  readNode,
  setLatest,
  startRun,
} from '#altay/store/log.ts';
import { MIGRATIONS } from '#altay/store/schema.ts';
import { withPath } from './temporary.ts';

async function withNode(work: (db: Database, run: string) => void) {
  await withPath((path) => {
    const db = openWriter(path);
    migrate(db, MIGRATIONS, 0);
    createNode(db, newId(), 'home');
    const run = newId();
    startRun(db, run);
    work(db, run);
    db.close();
  });
}

Deno.test('a new Home is ready, a new Facade is not filled', async () => {
  await withNode((db, run) => {
    const { role, seq, pos, paired, filled } = readNode(db);
    assertEquals([role, seq, pos, paired, filled], ['home', 1, 0, 0, 1]);
    assertEquals(currentRun(db), run);
    change(db, 'DELETE FROM node');
    createNode(db, newId(), 'facade');
    assertEquals(readNode(db).filled, 0);
  });
});

Deno.test('every run begins with an entry, and seq goes on', async () => {
  await withNode((db, run) => {
    change(db, 'UPDATE node SET paired = 1');
    const key = newId();
    appendEntries(db, run, [
      { at: formatPosition(run, 2), type: 'key-ready', collection: key, key },
    ]);
    const next = newId();
    startRun(db, next);
    assertEquals(currentRun(db), next);
    assertEquals(rows(db, 'SELECT * FROM runs ORDER BY first'), [
      { run, first: 1, last: 2 },
      { run: next, first: 3, last: 3 },
    ]);
    assertEquals(rows(db, 'SELECT seq, run, type, data FROM log'), [
      {
        seq: 2,
        run,
        type: 'key-ready',
        data: JSON.stringify({ collection: key, key }),
      },
      { seq: 3, run: next, type: 'started', data: '{}' },
    ]);
    assert(contains(db, null));
    assert(contains(db, formatPosition(run, 2)));
    assert(!contains(db, formatPosition(run, 3)));
    assert(!contains(db, formatPosition(newId(), 1)));
    assert(!contains(db, 'nonsense'));
  });
});

Deno.test('without a peer only positions are kept', async () => {
  await withNode((db, run) => {
    appendEntries(db, run, [{ at: formatPosition(run, 2), type: 'merged' }]);
    assertEquals(rows(db, 'SELECT * FROM log'), []);
    assertEquals(readNode(db).seq, 2);
  });
});

Deno.test('positions can be skipped, but never go back', async () => {
  await withNode((db, run) => {
    change(db, 'UPDATE node SET paired = 1');
    const at = (seq: number, of = run) =>
      ({ at: formatPosition(of, seq), type: 'merged' }) as const;
    appendEntries(db, run, [at(3), at(9)]);
    assertEquals(readNode(db).seq, 9);
    assertEquals(rows(db, 'SELECT first, last FROM runs'), [
      { first: 1, last: 9 },
    ]);
    assertEquals(rows(db, 'SELECT seq FROM log ORDER BY seq'), [
      { seq: 3 },
      { seq: 9 },
    ]);
    for (
      const wrong of [[at(9)], [at(8)], [at(11), at(11)], [at(12, newId())]]
    ) {
      assertThrows(() => appendEntries(db, run, wrong), Error, 'next');
    }
  });
});

Deno.test('what the peer logged counts per run', async () => {
  await withNode((db) => {
    const peer = newId();
    change(
      db,
      'INSERT INTO peer_runs (run, processed) VALUES (?, 7)',
      peer,
    );
    assert(hasProcessed(db, null));
    assert(hasProcessed(db, formatPosition(peer, 7)));
    assert(!hasProcessed(db, formatPosition(peer, 8)));
    assert(!hasProcessed(db, formatPosition(newId(), 1)));
    assert(!hasProcessed(db, 'nonsense'));
  });
});

Deno.test('the latest positions belong to one collection and one log', async () => {
  await withNode((db, run) => {
    const id = newId();
    assertEquals(latestOf(db, id), { home: null, facade: null });
    change(db, 'INSERT INTO collections (id) VALUES (?)', id);
    setLatest(db, id, 'home', formatPosition(run, 1));
    setLatest(db, id, 'facade', formatPosition(run, 2));
    setLatest(db, id, 'home', formatPosition(run, 3));
    const latest = {
      home: formatPosition(run, 3),
      facade: formatPosition(run, 2),
    };
    assertEquals(latestOf(db, id), latest);
  });
});

Deno.test('pos only grows', async () => {
  await withNode((db) => {
    assertEquals([nextPos(db), nextPos(db)], [1, 2]);
    assertEquals(readNode(db).pos, 2);
  });
});
