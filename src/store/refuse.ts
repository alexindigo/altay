// Which refused edits are kept, and when one ends. See amendment 14 of the Home-Facade API, and addendum 4 to wave 2.
//
// The rule behind all of it: no refused edit says the same as a version that the node holds of that item, or as
// another refused edit.
import { isSameContent } from '#altay/content/same.ts';
import type { Id, Position } from '#altay/contract/ids.ts';
import type {
  Plain,
  RefusedEntry,
  Revision,
} from '#altay/contract/revision.ts';
import type { Keeping, Ref } from '#altay/contract/vault.ts';
import { revisionData } from '#altay/crypto/associated.ts';
import { fromBase64 } from '#altay/crypto/bytes.ts';
import { isId } from '#altay/crypto/ids.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import type { CollectionKeys } from '#altay/crypto/keys.ts';
import { openRevision } from '#altay/crypto/revision.ts';
import { nameObject, uidTag } from '#altay/crypto/tags.ts';
import { deviceById, rootsOf } from './access.ts';
import { type Database, row, rows, run } from './database.ts';
import { applyDraft, Draft } from './draft.ts';
import type { ItemContent } from './edit.ts';
import { isRemoved, keysFrom, type KeysOf } from './import.ts';
import { hasProcessed } from './log.ts';
import {
  AccessLostError,
  type Device,
  findPlace,
  sealingKey,
} from './place.ts';
import { insertRefused, loadRefused } from './refused.ts';
import {
  insertRevision,
  loadRevision,
  type Marked,
  withMark,
} from './revisions.ts';
import type { Store } from './store.ts';

/** The same event or contact: by its name, or by its UID when it has another name now. */
type Item = Pick<Revision, 'collection' | 'object' | 'uidTag'>;

const SAME_ITEM = 'collection = ? AND (object = ? OR uid_tag = ?)';

const isSameItem = (one: Item, other: Item) =>
  one.collection === other.collection && (one.object === other.object ||
    (one.uidTag !== null && one.uidTag === other.uidTag));

function* heldVersions(db: Database, item: Item): Generator<Revision> {
  const found = rows<{ rev: Position }>(
    db,
    `SELECT rev FROM revisions
     WHERE ${SAME_ITEM} AND place = 'held' AND kind = 'item' ORDER BY id DESC`,
    item.collection,
    item.object,
    item.uidTag,
  );
  for (const { rev } of found) yield loadRevision(db, rev)!;
}

function* refusedEdits(db: Database, item: Item): Generator<Revision> {
  const found = rows<{ rev: Position }>(
    db,
    `SELECT rev FROM refused WHERE ${SAME_ITEM}`,
    item.collection,
    item.object,
    item.uidTag,
  );
  for (const { rev } of found) yield loadRefused(db, rev)!.revision;
}

/** Those that say the same. One that does not open says nothing. */
async function sameAs(
  keys: CollectionKeys,
  body: string,
  revisions: Iterable<Revision>,
): Promise<Position[]> {
  const same: Position[] = [];
  for (const revision of revisions) {
    const plain = await openItem(keys, revision);
    if (plain !== null && isSameContent(plain.body, body)) {
      same.push(revision.rev);
    }
  }
  return same;
}

type ItemPlain = Extract<Plain, { kind: 'item' }>;

async function openItem(
  keys: CollectionKeys,
  revision: Revision,
): Promise<ItemPlain | null> {
  try {
    const plain = await openRevision(keys, revision);
    return plain.kind === 'item' ? plain : null;
  } catch {
    return null;
  }
}

/** Rule 4: the refused edits that end because this version says the same. */
export async function endedBy(
  db: Database,
  keys: CollectionKeys,
  version: Item,
  plain: Plain,
): Promise<Position[]> {
  return plain.kind === 'item'
    ? await sameAs(keys, plain.body, refusedEdits(db, version))
    : [];
}

/** For an edit that got 412. Never throws: the answer to the app must not change. */
export async function keepRefused(
  store: Store,
  device: Device,
  at: Ref,
  content: ItemContent,
): Promise<Keeping> {
  try {
    return await store.write((db) => keep(store, db, device, at, content));
  } catch (error) {
    if (error instanceof AccessLostError) return { kind: 'not-kept' };
    return { kind: 'failed', reason: reasonOf(error) };
  }
}

async function keep(
  store: Store,
  db: Database,
  device: Device,
  { path, name }: Ref,
  content: ItemContent,
): Promise<Keeping> {
  const place = await findPlace(db, device, path);
  if (typeof place === 'string' || place.entry.access !== 'write') {
    return { kind: 'not-kept' };
  }
  const { entry, keys } = place;
  const item: Item = {
    collection: entry.id,
    object: await nameObject(keys.index, name),
    uidTag: content.uid === null ? null : await uidTag(keys.index, content.uid),
  };
  const known = [
    ...await sameAs(keys, content.body, heldVersions(db, item)),
    ...await sameAs(keys, content.body, refusedEdits(db, item)),
  ];
  if (known.length > 0) return { kind: 'not-kept' };
  const time = store.clock();
  const draft = new Draft(store.run, db);
  const edit = { collection: entry.id, key: sealingKey(db, entry), time };
  await draft.refuse(keys, edit, { kind: 'item', name, ...content }, device);
  // Not urgent: the reserve of a full disk is for deletions.
  store.commit(() => applyDraft(store, db, draft, time));
  return { kind: 'kept' };
}

/** The kind of an error. Its message could have something that must not be in a log. */
export function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const { errcode } = error as { errcode?: unknown };
  return typeof errcode === 'number' ? `${error.name} ${errcode}` : error.name;
}

export type PreparedRefused = {
  entry: RefusedEntry;
  /** Whose device it is. */
  account: Id | null;
  /** `unreadable`: Home cannot open it, or it is not what it says. */
  verdict: 'new' | 'known' | 'unreadable';
  marked: Marked;
};

/**
 * Home, within a write: what needs keys, before the transaction. `alongside` are the revisions of the same
 * transaction, which Home does not hold yet. Throws for something that is no refused edit at all.
 */
export async function prepareRefused(
  store: Store,
  db: Database,
  entries: readonly RefusedEntry[],
  alongside: readonly Revision[] = [],
  keysOf: KeysOf = keysFrom((collection) => rootsOf(db, collection)),
): Promise<PreparedRefused[]> {
  if (store.role !== 'home') throw new Error('only Home takes refused edits');
  const prepared: PreparedRefused[] = [];
  for (const entry of entries) {
    const { revision, device } = entry;
    requireShape(entry);
    const keys = await keysOf(revision.collection);
    const plain = keys && await openItem(keys, revision);
    let verdict: PreparedRefused['verdict'] = 'unreadable';
    if (keys !== null && plain !== null && revision.replaces.length === 0) {
      const earlier = prepared.filter((one) => one.verdict === 'new')
        .map((one) => one.entry.revision);
      const others = [...alongside, ...earlier]
        .filter((one) => one.rev !== revision.rev && isSameItem(one, revision));
      const known = [
        ...await sameAs(keys, plain.body, heldVersions(db, revision)),
        ...await sameAs(keys, plain.body, refusedEdits(db, revision)),
        ...await sameAs(keys, plain.body, others),
      ];
      verdict = known.length > 0 ? 'known' : 'new';
    }
    const account = await accountOf(db, device);
    prepared.push({
      entry,
      account,
      verdict,
      marked: await withMark(revision),
    });
  }
  return prepared;
}

function requireShape({ device, revision }: RefusedEntry): void {
  revisionData(revision);
  if (!isId(device) || fromBase64(revision.sealed).length === 0) {
    throw new TypeError('malformed refused edit');
  }
}

/** `null` when the device was removed. */
async function accountOf(db: Database, device: Id): Promise<Id | null> {
  const record = deviceById(db, device);
  if (!record?.unlock) return null;
  return (await openKeyring(record.unlock, record)).account;
}

/**
 * Part of a transaction, before `processed` moves on. It changes nothing that apps can see, so the latest positions
 * of 11.1 stay as they are too.
 */
export function applyRefused(
  db: Database,
  prepared: readonly PreparedRefused[],
  now: number,
): void {
  for (const { entry, account, verdict, marked } of prepared) {
    const { device, revision } = entry;
    if (isRemoved(db, revision.collection)) continue; // rule 8
    if (verdict === 'known' || wasHere(db, revision.rev)) continue;
    if (verdict === 'new') {
      insertRefused(db, { revision, device, account, learned: now });
      continue;
    }
    // To the unreadable edits. The Facade has nothing to take back, so it is not told.
    insertRevision(db, marked, 'quarantined', now);
    run(
      db,
      'INSERT OR IGNORE INTO rejected (rev, reported) VALUES (?, 1)',
      revision.rev,
    );
  }
}

/** It is here, or it was and somebody deleted it. A full exchange can bring it again. */
function wasHere(db: Database, rev: Position): boolean {
  return hasProcessed(db, rev) || row(
        db,
        `SELECT 1 FROM refused WHERE rev = ?1
         UNION ALL SELECT 1 FROM revisions WHERE rev = ?1`,
        rev,
      ) !== undefined;
}

/** Home: refused edits from the Facade, in a transaction of their own. */
export async function importRefused(
  store: Store,
  entries: readonly RefusedEntry[],
): Promise<void> {
  await store.write(async (db) => {
    const prepared = await prepareRefused(store, db, entries);
    store.commit(() => applyRefused(db, prepared, store.clock()));
  });
}
