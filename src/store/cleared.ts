// Deleting a conflict for good, on both nodes. See the Home-Facade API, section 7.5. Home decides, and both keep a mark
// without content: whatever it names stays replaced, so nothing of a deleted conflict comes back.
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import type { ClearedMark } from '#altay/contract/revision.ts';
import { isId, isMark, markOf, parsePosition } from '#altay/crypto/ids.ts';
import { noteConflicts } from './conflicts.ts';
import { type Database, row, rows, run } from './database.ts';
import { Draft } from './draft.ts';
import { isRemoved } from './import.ts';
import { appendEntries } from './log.ts';
import { type Going, removeRevisions } from './removal.ts';
import { splitMarks, updateShown } from './revisions.ts';
import type { Store } from './store.ts';

/**
 * Can Home delete this conflict now? `server`: not before the public server has it. `other-version`: not before
 * another version with the same name is gone, or that one would appear in the apps. `null`: it is no conflict.
 */
export type ClearState = 'ready' | 'server' | 'other-version';

export function clearState(db: Database, rev: Position): ClearState | null {
  const found = row<{ known: 0 | 1; others: 0 | 1 }>(
    db,
    `SELECT r.shared IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM log WHERE log.rev = r.rev) AS known,
       o.shown = r.rev AND EXISTS (SELECT 1 FROM conflicts x
         JOIN revisions other ON other.rev = x.rev
         WHERE other.collection = r.collection AND other.object = r.object
           AND other.rev <> r.rev) AS others
     FROM conflicts c JOIN revisions r ON r.rev = c.rev
     JOIN objects o ON o.collection = r.collection AND o.object = r.object
     WHERE c.rev = ?`,
    rev,
  );
  if (found === undefined) return null;
  if (found.known === 0) return 'server';
  return found.others === 1 ? 'other-version' : 'ready';
}

/** Part of a transaction, Home only. Returns whether it could be deleted: only when its state is `ready`. */
export function clearConflict(
  store: Store,
  db: Database,
  rev: Position,
): boolean {
  if (store.role !== 'home') throw new Error('only Home deletes conflicts');
  if (clearState(db, rev) !== 'ready') return false;
  const { collection, mark, replaces } = row<
    { collection: Id; mark: Mark; replaces: string }
  >(
    db,
    'SELECT collection, mark, replaces FROM revisions WHERE rev = ?',
    rev,
  )!;
  addMark(db, { collection, rev, replaces: splitMarks(replaces) }, mark);
  sweepCleared(store, db, collection);
  // Read again: what was deleted with it is in there now.
  const draft = new Draft(store.run, db);
  draft.add({ type: 'cleared', ...clearedMark(db, rev)! });
  appendEntries(db, store.run, draft.entries);
  return true;
}

/**
 * Part of a transaction, Home only: all that lost before `time` without a break since, one after the other, because each
 * one can make the next possible. Returns how many.
 */
export function clearConflictsBefore(
  store: Store,
  db: Database,
  time: number,
): number {
  let cleared = 0;
  while (true) {
    const old = rows<{ rev: Position }>(
      db,
      'SELECT rev FROM conflicts WHERE since < ? ORDER BY since, rev',
      time,
    );
    const before = cleared;
    for (const { rev } of old) if (clearConflict(store, db, rev)) cleared++;
    if (cleared === before) return cleared;
  }
}

export type PreparedCleared = { cleared: ClearedMark; mark: Mark };

/** What needs time, before the transaction. Throws `TypeError` for something that is no mark at all. */
export async function prepareCleared(
  marks: readonly ClearedMark[],
): Promise<PreparedCleared[]> {
  const prepared: PreparedCleared[] = [];
  for (const { collection, rev, replaces } of marks) {
    const isValid = isId(collection) && parsePosition(rev) !== null &&
      replaces.every(isMark);
    if (!isValid) throw new TypeError('malformed cleared mark');
    const cleared = { collection, rev, replaces: [...replaces] };
    prepared.push({ cleared, mark: await markOf(rev) });
  }
  return prepared;
}

/**
 * Part of a transaction, Facade only: what Home says in its log or in `merge`. Takes over the marks and deletes what
 * they name. Any order, any number of times.
 */
export function applyCleared(
  store: Store,
  db: Database,
  prepared: readonly PreparedCleared[],
  now: number,
): void {
  if (store.role !== 'facade') throw new Error('Home makes the marks itself');
  mergeCleared(store, db, prepared, now);
}

/**
 * Part of a transaction, Home only: the marks in `all`. Only Home makes marks. So it takes nothing from them, also not
 * for a mark that it has, unless it was rolled back itself (8.4, at the `hello` of this exchange): then it takes them
 * all. Returns the false ones, which it has never made. The admin must be told of them.
 */
export function takeCleared(
  store: Store,
  db: Database,
  prepared: readonly PreparedCleared[],
  { rolledBack, now }: { rolledBack: boolean; now: number },
): ClearedMark[] {
  if (store.role !== 'home') throw new Error('only Home asks for `all`');
  if (rolledBack) {
    mergeCleared(store, db, prepared, now);
    return [];
  }
  return prepared.map(({ cleared }) => cleared).filter(({ rev, collection }) =>
    !isCleared(db, rev) && !isRemoved(db, collection)
  );
}

function mergeCleared(
  store: Store,
  db: Database,
  prepared: readonly PreparedCleared[],
  now: number,
): void {
  const wanted = prepared.filter(({ cleared }) =>
    !isRemoved(db, cleared.collection)
  );
  const byCollection = Map.groupBy(wanted, (one) => one.cleared.collection);
  for (const [collection, all] of byCollection) {
    for (const { cleared, mark } of all) addMark(db, cleared, mark);
    const marks = all.flatMap((
      { cleared, mark },
    ) => [mark, ...cleared.replaces]);
    // Also for a version that is replaced now, but has to wait until it is shared.
    const affected = { objects: new Set<string>(), marks: new Set(marks) };
    if (isHeld(db, collection)) {
      const touched = updateShown(db, collection, new Set(), affected);
      noteConflicts(store, db, collection, touched, now);
    }
    sweepCleared(store, db, collection);
  }
}

function isHeld(db: Database, collection: Id): boolean {
  const found = 'SELECT 1 FROM collections WHERE id = ?';
  return row(db, found, collection) !== undefined;
}

export function isCleared(db: Database, rev: Position): boolean {
  return row(db, 'SELECT 1 FROM cleared WHERE rev = ?', rev) !== undefined;
}

export function clearedMark(db: Database, rev: Position): ClearedMark | null {
  const found = row<{ collection: Id; mark: Mark }>(
    db,
    'SELECT collection, mark FROM cleared WHERE rev = ?',
    rev,
  );
  if (found === undefined) return null;
  const replaces = rows<{ mark: Mark }>(
    db,
    'SELECT mark FROM cleared_marks WHERE rev = ? AND mark <> ? ORDER BY mark',
    rev,
    found.mark,
  ).map(({ mark }) => mark);
  return { collection: found.collection, rev, replaces };
}

/**
 * The marks for `all` and `merge`, in the order of `rev`. There is no limit to them, so they go in pages of their own:
 * each one is read when it is asked for, and `after` is the `rev` of the last one on the page before.
 */
export function* allCleared(
  db: Database,
  after: Position = '',
): Generator<ClearedMark> {
  let last = after;
  while (true) {
    const next = row<{ rev: Position }>(
      db,
      'SELECT rev FROM cleared WHERE rev > ? ORDER BY rev LIMIT 1',
      last,
    );
    if (next === undefined) return;
    yield clearedMark(db, next.rev)!;
    last = next.rev;
  }
}

/** Part of a transaction. The collection was removed. */
export function forgetCleared(db: Database, collection: Id): void {
  run(db, 'DELETE FROM cleared WHERE collection = ?', collection);
}

/** Adds to what the mark names already. */
function addMark(
  db: Database,
  { collection, rev, replaces }: ClearedMark,
  mark: Mark,
): void {
  run(
    db,
    'INSERT OR IGNORE INTO cleared (rev, collection, mark) VALUES (?, ?, ?)',
    rev,
    collection,
    mark,
  );
  addNames(db, collection, rev, [mark, ...replaces]);
}

function addNames(
  db: Database,
  collection: Id,
  rev: Position,
  marks: Iterable<Mark>,
): void {
  for (const mark of marks) {
    const add = 'INSERT OR IGNORE INTO cleared_marks VALUES (?, ?, ?)';
    run(db, add, collection, mark, rev);
  }
}

/**
 * Part of a transaction: deletes the revisions that a mark names as its `rev`, and every shared one that only marks
 * replace. What these had replaced goes into the mark, so that none of it becomes a candidate.
 */
export function sweepCleared(
  store: Store,
  db: Database,
  collection: Id,
): void {
  while (true) {
    const gone = rows<Going & { over: Position }>(
      db,
      `SELECT r.rev, r.object, r.replaces,
         EXISTS (SELECT 1 FROM log WHERE log.rev = r.rev) AS logged,
         coalesce((SELECT c.rev FROM cleared c WHERE c.rev = r.rev),
           min(m.rev)) AS over
       FROM cleared_marks m JOIN revisions r
         ON r.collection = m.collection AND r.mark = m.mark
       WHERE m.collection = ? AND r.place = 'held'
         AND (EXISTS (SELECT 1 FROM cleared c WHERE c.rev = r.rev)
           OR r.shared IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM log WHERE log.rev = r.rev)
             AND NOT EXISTS (SELECT 1 FROM replaces x
               WHERE x.collection = r.collection AND x.mark = r.mark
                 AND x.rev <> r.rev
                 AND NOT EXISTS (SELECT 1 FROM cleared c WHERE c.rev = x.rev)))
       GROUP BY r.rev ORDER BY r.id`,
      collection,
    );
    if (gone.length === 0) return;
    for (const { over, replaces } of gone) {
      addNames(db, collection, over, splitMarks(replaces));
    }
    removeRevisions(store, db, collection, gone, 'cleared');
  }
}

/** Part of a transaction: the texts that only the log still needed, once it has let them go. */
export function dropSetAside(db: Database): void {
  run(
    db,
    `DELETE FROM revisions WHERE place = 'quarantined'
       AND EXISTS (SELECT 1 FROM cleared c WHERE c.rev = revisions.rev)
       AND NOT EXISTS (SELECT 1 FROM log WHERE log.rev = revisions.rev)`,
  );
}
