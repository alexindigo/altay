// What may be removed, and when. See the Home-Facade API, section 7.4 and amendment 6.
import type { Id, Mark } from '#altay/contract/ids.ts';
import { deleteOldConflicts } from './admin/settings.ts';
import { dropSetAside, sweepCleared } from './cleared.ts';
import { type Database, row, rows } from './database.ts';
import { readNode } from './log.ts';
import { type Going, removeRevisions } from './removal.ts';
import { splitMarks } from './revisions.ts';
import type { Store } from './store.ts';

export const KEEP_MS = 180 * 24 * 60 * 60 * 1000;

export type CleanOptions = {
  /** Row 3. Only a Facade that runs out of space may shorten it. */
  history?: number;
};

type Old = Going & { shared: number | null };

export async function clean(
  store: Store,
  { history = KEEP_MS }: CleanOptions = {},
): Promise<void> {
  if (store.role === 'home' && history < KEEP_MS) {
    throw new Error('Home never shortens its history');
  }
  const waiting = await cleanOnce(store, history);
  // Row 4. Not within a write: catching up needs to write itself.
  if (waiting && await store.catchUps.now()) await cleanOnce(store, history);
}

/** Returns whether a deleted object only waits for the peer. */
function cleanOnce(store: Store, history: number): Promise<boolean> {
  return store.write((db) => {
    const now = store.clock();
    const clean = () => {
      const caughtUp = readNode(db).paired ? store.catchUps.since : Infinity;
      let waiting = false;
      if (store.role === 'home') deleteOldConflicts(store, db, now);
      dropSetAside(db);
      for (const { id } of rows<{ id: Id }>(db, 'SELECT id FROM collections')) {
        sweepCleared(store, db, id);
        if (removeDeleted(store, db, id, now, caughtUp)) waiting = true;
        removeRevisions(
          store,
          db,
          id,
          oldHistory(db, id, now - history),
          'clean-up',
        );
      }
      return waiting;
    };
    return Promise.resolve(store.commit(clean, { urgent: true }));
  });
}

/** Row 4: a deleted object as a whole, with everything it replaces, also of other objects. */
function removeDeleted(
  store: Store,
  db: Database,
  collection: Id,
  now: number,
  caughtUp: number,
): boolean {
  let waiting = false;
  const deleted = `SELECT o.object FROM objects o
    JOIN revisions r ON r.rev = o.shown
    WHERE o.collection = ? AND r.kind = 'deleted'`;
  for (const { object } of rows<{ object: string }>(db, deleted, collection)) {
    // Removing another object may have changed this one.
    const still = `${deleted} AND o.object = ?`;
    if (row(db, still, collection, object) === undefined) continue;
    const all = wholeObject(db, collection, object);
    const last = lastShared(all);
    if (last === null || now - last < KEEP_MS) continue;
    if (caughtUp > last) {
      removeRevisions(store, db, collection, all, 'clean-up');
    } else waiting = true;
  }
  return waiting;
}

const OLD = `SELECT r.rev, r.object, r.replaces, r.shared,
  EXISTS (SELECT 1 FROM log WHERE log.rev = r.rev) AS logged FROM revisions r`;

function wholeObject(db: Database, collection: Id, object: string): Old[] {
  const own = rows<Old>(
    db,
    `${OLD} WHERE r.collection = ? AND r.object = ? AND r.place = 'held'`,
    collection,
    object,
  );
  const all = new Map(own.map((one) => [one.rev, one]));
  for (const mark of marksOf(own)) {
    const other = row<Old>(
      db,
      `${OLD} WHERE r.collection = ? AND r.mark = ? AND r.place = 'held'`,
      collection,
      mark,
    );
    if (other !== undefined) all.set(other.rev, other);
  }
  return [...all.values()];
}

function marksOf(revisions: readonly Old[]): Set<Mark> {
  return new Set(revisions.flatMap(({ replaces }) => splitMarks(replaces)));
}

/** `null` while one of them is not shared, or still waits in the log for the peer to confirm it. */
function lastShared(revisions: readonly Old[]): number | null {
  let last = -Infinity;
  for (const { shared, logged } of revisions) {
    if (shared === null || logged === 1) return null;
    last = Math.max(last, shared);
  }
  return last;
}

/**
 * Row 3 (amendment 6): a held revision that replaces it is shared since `limit` or longer. So a version
 * stays for its time after it was replaced, however old it was then.
 */
function oldHistory(db: Database, collection: Id, limit: number): Old[] {
  return rows<Old>(
    db,
    `${OLD} WHERE r.collection = ? AND r.place = 'held'
       AND r.shared IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM log WHERE log.rev = r.rev)
       AND EXISTS (SELECT 1 FROM replaces x JOIN revisions y ON y.rev = x.rev
         WHERE x.collection = r.collection AND x.mark = r.mark
           AND x.rev <> r.rev AND y.shared <= ?)`,
    collection,
    limit,
  );
}
