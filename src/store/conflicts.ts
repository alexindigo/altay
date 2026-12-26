// Since when a version loses at Home, without a break (7.5 of the Home-Facade API). It counts from then until the version
// is deleted, so that nobody misses one that arrives after a long outage. Losing properties count too.
import type { Id } from '#altay/contract/ids.ts';
import { type Database, run } from './database.ts';
import { REPLACED } from './revisions.ts';
import type { Store } from './store.ts';

/** Losing candidates of one object (7.2), and all of an item that gives way to a better one (7.3). */
const LOST = `SELECT r.rev FROM revisions r
  JOIN objects o ON o.collection = r.collection AND o.object = r.object
  WHERE r.collection = ? AND r.object = ? AND r.place = 'held'
    AND r.kind <> 'deleted' AND NOT ${REPLACED}
    AND (r.rev <> o.shown OR o.visible = 0)`;

/** Part of a transaction, after `updateShown`. One that wins again and loses later begins anew. */
export function noteConflicts(
  store: Store,
  db: Database,
  collection: Id,
  objects: Iterable<string>,
  now: number,
): void {
  if (store.role !== 'home') return;
  for (const object of objects) {
    run(
      db,
      `DELETE FROM conflicts WHERE rev IN (SELECT rev FROM revisions
         WHERE collection = ? AND object = ?) AND rev NOT IN (${LOST})`,
      collection,
      object,
      collection,
      object,
    );
    run(
      db,
      `INSERT OR IGNORE INTO conflicts SELECT rev, ? FROM (${LOST})`,
      now,
      collection,
      object,
    );
  }
}
