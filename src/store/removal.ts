// Taking held revisions away, and what follows for apps. See the Home-Facade API, sections 7.4, 7.5 and 11.1.
import type { Id, Position } from '#altay/contract/ids.ts';
import { noteConflicts } from './conflicts.ts';
import { type Database, row, run } from './database.ts';
import { nextPos } from './log.ts';
import { affectedBy, objectRow, splitMarks, updateShown } from './revisions.ts';
import type { Store } from './store.ts';

export type Going = {
  rev: Position;
  object: string;
  /** Joined by commas. */
  replaces: string;
  /** The log still needs its text. It is only set aside then. */
  logged: 0 | 1;
};

/**
 * Part of a transaction. Nobody knows the name of an object that is empty afterwards, so tokens from before its last
 * change are no good any more. `clean-up`: that change is now. `cleared`: apps notice nothing, so it is the one before.
 */
export function removeRevisions(
  store: Store,
  db: Database,
  collection: Id,
  gone: readonly Going[],
  reason: 'clean-up' | 'cleared',
): void {
  if (gone.length === 0) return;
  for (const { rev, logged } of gone) {
    if (logged === 1) setAside(db, rev);
    else run(db, 'DELETE FROM revisions WHERE rev = ?', rev);
  }
  const removed = gone.map(({ object, replaces }) => ({
    object,
    replaces: splitMarks(replaces),
  }));
  for (const { replaces } of removed) store.cleanedNames.add(replaces);
  const touched = updateShown(db, collection, new Set(), affectedBy(removed));
  noteConflicts(store, db, collection, touched, store.clock());
  const emptied = [...new Set(gone.map(({ object }) => object))]
    .filter((object) => isEmpty(db, collection, object));
  if (emptied.length === 0) return;
  let floor = 0;
  for (const object of emptied) {
    floor = Math.max(floor, objectRow(db, collection, object)?.pos ?? 0);
    run(
      db,
      'DELETE FROM objects WHERE collection = ? AND object = ?',
      collection,
      object,
    );
  }
  if (reason === 'clean-up') floor = nextPos(db);
  run(
    db,
    'UPDATE collections SET floor = max(floor, ?) WHERE id = ?',
    floor,
    collection,
  );
}

/** Like a rejected one: it takes part in nothing, and goes when the peer has confirmed it. */
function setAside(db: Database, rev: Position): void {
  run(db, 'DELETE FROM replaces WHERE rev = ?', rev);
  run(db, "UPDATE revisions SET place = 'quarantined' WHERE rev = ?", rev);
}

function isEmpty(db: Database, collection: Id, object: string): boolean {
  return row(
    db,
    `SELECT 1 FROM revisions
     WHERE collection = ? AND object = ? AND place = 'held'`,
    collection,
    object,
  ) === undefined;
}
