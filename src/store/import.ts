// Revisions from the peer, in any order and any number of times. See the Home-Facade API, sections 7.4 and 9.
import type { Id, Position } from '#altay/contract/ids.ts';
import type {
  CollectionRoots,
  Entry,
  Plain,
  Revision,
} from '#altay/contract/revision.ts';
import { revisionData } from '#altay/crypto/associated.ts';
import { fromBase64 } from '#altay/crypto/bytes.ts';
import { type CollectionKeys, collectionKeys } from '#altay/crypto/keys.ts';
import { openRevision } from '#altay/crypto/revision.ts';
import { rootsOf } from './access.ts';
import { deleteCleared, extendMarks, isCleared } from './cleared.ts';
import { noteConflicts } from './conflicts.ts';
import { type Database, row, run } from './database.ts';
import { Draft } from './draft.ts';
import { appendEntries } from './log.ts';
import { endedBy } from './refuse.ts';
import { deleteRefused } from './refused.ts';
import {
  affectedBy,
  holdRevisions,
  insertRevision,
  type Marked,
  updateShown,
  withMark,
} from './revisions.ts';
import type { Store } from './store.ts';

export type Arrival = Marked & {
  /** Home opened it and it is what it says. A Facade cannot check and trusts Home. */
  genuine: boolean;
  /** Home: the refused edits that say the same, and end with it. */
  ends: Position[];
};

export async function importRevisions(
  store: Store,
  revisions: readonly Revision[],
): Promise<void> {
  await store.write(async (db) => {
    const arrivals = await prepareImport(store, db, revisions);
    const now = store.clock();
    store.commit(() => applyImport(store, db, arrivals, now));
  });
}

export type KeysOf = (collection: Id) => Promise<CollectionKeys | null>;

/** Derives the keys of each collection once. */
export function keysFrom(
  roots: (collection: Id) => CollectionRoots | null,
): KeysOf {
  const known = new Map<Id, CollectionKeys | null>();
  return async (collection) => {
    let keys = known.get(collection);
    if (keys === undefined) {
      const found = roots(collection);
      keys = found && await collectionKeys(found);
      known.set(collection, keys);
    }
    return keys;
  };
}

/** What needs keys or time, before the transaction. Throws for something that is no revision at all. */
export async function prepareImport(
  store: Store,
  db: Database,
  revisions: readonly Revision[],
  keysOf: KeysOf = keysFrom((collection) => rootsOf(db, collection)),
): Promise<Arrival[]> {
  const arrivals: Arrival[] = [];
  for (const revision of revisions) {
    revisionData(revision);
    if (fromBase64(revision.sealed).length === 0) {
      throw new TypeError('malformed revision');
    }
    const marked = await withMark(revision);
    if (store.role === 'facade') {
      arrivals.push({ ...marked, genuine: true, ends: [] });
      continue;
    }
    const keys = await keysOf(revision.collection);
    const plain = keys && await opened(keys, revision);
    const ends = keys && plain ? await endedBy(db, keys, revision, plain) : [];
    arrivals.push({ ...marked, genuine: plain !== null, ends });
  }
  return arrivals;
}

async function opened(
  keys: CollectionKeys,
  revision: Revision,
): Promise<Plain | null> {
  try {
    return await openRevision(keys, revision);
  } catch {
    return null;
  }
}

/** Part of a transaction. */
export function applyImport(
  store: Store,
  db: Database,
  arrivals: readonly Arrival[],
  now: number,
): void {
  const held = new Map<Id, Marked[]>();
  const refused: Marked[] = [];
  const seen = new Set<Position>();
  for (const arrival of arrivals) {
    const { collection, rev } = arrival.revision;
    // A deleted conflict counts as processed, whatever it says now.
    if (seen.has(rev) || isCleared(db, rev)) continue;
    if (markShared(db, rev, now)) continue;
    seen.add(rev);
    if (store.role === 'facade' && isRejected(db, rev)) continue;
    if (!arrival.genuine) {
      refused.push(arrival);
    } else if (!isRemoved(db, collection)) {
      held.set(collection, [...held.get(collection) ?? [], arrival]);
      for (const one of arrival.ends) deleteRefused(db, one);
    } else if (store.role === 'home') {
      insertRevision(db, arrival, 'removed', now);
    }
  }
  quarantine(store, db, refused, now);
  for (const [collection, added] of held) {
    const touched = holdRevisions(db, collection, added, now);
    noteConflicts(store, db, collection, touched, now);
    extendMarks(db, collection, now);
    if (added.some(({ revision }) => revision.kind === 'props')) {
      deleteCleared(store, db, collection);
    }
  }
}

/** False when this node does not have the revision. Otherwise only that the peer has it is new. */
function markShared(db: Database, rev: Position, now: number): boolean {
  if (row(db, 'SELECT 1 FROM revisions WHERE rev = ?', rev) === undefined) {
    return false;
  }
  run(
    db,
    'UPDATE revisions SET shared = ? WHERE rev = ? AND shared IS NULL',
    now,
    rev,
  );
  return true;
}

/** Home keeps what it cannot verify, but never shows it, and tells the Facade. */
function quarantine(
  store: Store,
  db: Database,
  refused: readonly Marked[],
  now: number,
): void {
  if (refused.length === 0) return;
  const draft = new Draft(store, db);
  const entries: Entry[] = [];
  for (const one of refused) {
    const { rev, collection, object } = one.revision;
    insertRevision(db, one, 'quarantined', now);
    run(db, 'INSERT INTO rejected (rev) VALUES (?)', rev);
    entries.push({ at: draft.next(), type: 'rejected', rev });
    const known = 'SELECT 1 FROM collections WHERE id = ?';
    if (row(db, known, collection) === undefined) continue;
    updateShown(db, collection, new Set([object]), affectedBy([]));
  }
  appendEntries(db, store.run, entries);
}

function isRejected(db: Database, rev: Position): boolean {
  return row(db, 'SELECT 1 FROM rejected WHERE rev = ?', rev) !== undefined;
}

export function isRemoved(db: Database, id: Id): boolean {
  return row(db, 'SELECT 1 FROM removed WHERE id = ?', id) !== undefined;
}
