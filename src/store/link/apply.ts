// What arrives from the peer. See the Home-Facade API, sections 8.3 and 9. Everything here is part of a transaction.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Entry, OtherEntry } from '#altay/contract/revision.ts';
import { forgetCollection, forgetDevice, storeDevice } from '../access.ts';
import { applyCleared, type PreparedCleared } from '../cleared.ts';
import { type Database, row, run } from '../database.ts';
import { applyImport, type Arrival, isRemoved } from '../import.ts';
import { setLatest } from '../log.ts';
import { applyRefused, type PreparedRefused } from '../refuse.ts';
import { affectedBy, splitMarks, updateShown } from '../revisions.ts';
import type { Store } from '../store.ts';
import { peerOf } from './peer.ts';

/** What `prepareImport`, `prepareRefused` and `prepareCleared` made of the entries. */
export type Prepared = {
  arrivals: readonly Arrival[];
  /** Home only: a Facade never gets one. */
  refused: readonly PreparedRefused[];
  /** Facade only, by the entry: only Home deletes conflicts. */
  cleared: ReadonlyMap<Entry, readonly PreparedCleared[]>;
};

/** `cleared` is not here, because it needs something before the transaction. */
export type SimpleEntry = Exclude<OtherEntry, { type: 'cleared' }>;

/** In the order of the log. */
export function applyEntries(
  store: Store,
  db: Database,
  entries: readonly Entry[],
  { arrivals, refused, cleared }: Prepared,
  now: number,
): void {
  const byRev = new Map(arrivals.map((one) => [one.revision.rev, one]));
  let waiting: Arrival[] = [];
  const importWaiting = () => {
    applyImport(store, db, waiting, now);
    for (const { revision: { collection, rev } } of waiting) {
      setLatest(db, collection, peerOf(store.role), rev);
    }
    waiting = [];
  };
  for (const entry of entries) {
    if (entry.type === 'revision') {
      waiting.push(byRev.get(entry.revision.rev)!);
      continue;
    }
    if (entry.type === 'refused') continue;
    importWaiting();
    // Home decides everything else (P8), whatever a Facade sends.
    if (store.role === 'home') continue;
    if (entry.type !== 'cleared') applyOther(db, entry, entry.at);
    // No `setLatest`: apps notice nothing of it, so tokens stay as they are.
    else applyCleared(store, db, cleared.get(entry)!, now);
  }
  importWaiting();
  // No version depends on them, so their place among the others does not matter.
  applyRefused(db, refused, now);
}

/** Facade only. `at` is `null` for an entry of a full exchange, which is not from the log. */
export function applyOther(
  db: Database,
  entry: SimpleEntry,
  at: Position | null,
): void {
  switch (entry.type) {
    case 'started':
    case 'merged':
      return;
    case 'key-ready':
      return addReadyKey(db, entry.collection, entry.key);
    case 'device':
      if (!isRemoved(db, entry.record.device)) {
        storeDevice(db, entry.record, null);
      }
      return;
    case 'device-removed':
      return forgetDevice(db, entry.device);
    case 'collection-removed':
      return dropCollection(db, entry.id);
    case 'rejected': {
      const collection = reject(db, entry.rev);
      if (collection !== null && at !== null) {
        setLatest(db, collection, 'home', at);
      }
    }
  }
}

export function addReadyKey(db: Database, collection: Id, key: Id): void {
  run(db, 'INSERT OR IGNORE INTO ready_keys VALUES (?, ?)', key, collection);
}

/** On a Facade its revisions go too, except those that Home has not confirmed. They stay in the log. */
export function dropCollection(db: Database, collection: Id): void {
  if (isRemoved(db, collection)) return;
  forgetCollection(db, collection);
  run(
    db,
    `DELETE FROM revisions WHERE collection = ? AND place = 'removed'
       AND (SELECT role FROM node) = 'facade'
       AND NOT EXISTS (SELECT 1 FROM log WHERE log.rev = revisions.rev)`,
    collection,
  );
}

type Held = {
  collection: Id;
  object: string;
  replaces: string;
  place: string;
  logged: 0 | 1;
};

/**
 * Facade: Home could not verify this revision, so it is gone for good, and the rule of 7.2 picks among
 * the rest. While the log needs it, it is only set aside. Returns its collection, if it was held.
 */
export function reject(db: Database, rev: Position): Id | null {
  run(db, 'INSERT OR IGNORE INTO rejected (rev) VALUES (?)', rev);
  const found = row<Held>(
    db,
    `SELECT collection, object, replaces, place,
       EXISTS (SELECT 1 FROM log WHERE log.rev = r.rev) AS logged
     FROM revisions r WHERE rev = ?`,
    rev,
  );
  if (found === undefined) return null;
  const { collection, object, place, logged } = found;
  if (logged === 1) {
    run(db, 'DELETE FROM replaces WHERE rev = ?', rev);
    run(
      db,
      "UPDATE revisions SET place = 'quarantined' WHERE rev = ?",
      rev,
    );
  } else run(db, 'DELETE FROM revisions WHERE rev = ?', rev);
  if (place !== 'held') return null;
  const gone = { object, replaces: splitMarks(found.replaces) };
  updateShown(db, collection, new Set([object]), affectedBy([gone]));
  return collection;
}
