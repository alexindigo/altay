// Accounts, collections and devices. See the Home-Facade API, section 6. Home's administration builds on it.
import type { Id } from '#altay/contract/ids.ts';
import type {
  CollectionRoots,
  CollectionType,
  DeviceRecord,
  Keyring,
  KeyringEntry,
  Props,
} from '#altay/contract/revision.ts';
import type { Bytes } from '#altay/crypto/bytes.ts';
import { openKeyring, sealKeyring } from '#altay/crypto/keyring.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import { type Database, row, rows, run } from './database.ts';
import { applyDraft, Draft } from './draft.ts';
import { forgetCleared } from './cleared.ts';
import { forgetRefused } from './refused.ts';
import type { Store } from './store.ts';

export type NewCollection = CollectionRoots & {
  id: Id;
  path: string;
  type: CollectionType;
  props: Props;
};

/** `unlock` opens the keyring. Only Home may have it. */
export type HomeDevice = { record: DeviceRecord; unlock: Bytes };

export type AccessRecords = {
  accounts?: { id: Id; username: string }[];
  collections?: NewCollection[];
  devices?: HomeDevice[];
};

export type DeviceRow = DeviceRecord & { unlock: Bytes | null };

/** Stores what Home decided, in one transaction. Home only. */
export async function writeAccess(
  store: Store,
  records: AccessRecords,
): Promise<void> {
  await store.write(async (db) => {
    const draft = new Draft(store.run, db);
    const apply = await prepareAccess(store, db, draft, records);
    store.commit(apply);
  });
}

/** Within a write. The result belongs into its `commit`. */
export async function prepareAccess(
  store: Store,
  db: Database,
  draft: Draft,
  records: AccessRecords,
): Promise<() => void> {
  if (store.role !== 'home') throw new Error('only Home manages access');
  const { accounts = [], collections = [], devices = [] } = records;
  const now = store.clock();
  // The properties go first: a device must not learn of a collection that has none (8.3).
  for (const { id, props, ...roots } of collections) {
    const key = roots.seals[0].key;
    const edit = { collection: id, key, replaces: [], time: now };
    const plain = { kind: 'props', props } as const;
    await draft.seal(await collectionKeys(roots), edit, plain);
  }
  for (const { record } of devices) draft.add({ type: 'device', record });
  return () => {
    for (const { id, username } of accounts) {
      run(db, 'INSERT INTO accounts VALUES (?, ?)', id, username);
    }
    for (const collection of collections) insertCollection(db, collection);
    for (const { record, unlock } of devices) storeDevice(db, record, unlock);
    applyDraft(store, db, draft, now);
  };
}

function insertCollection(db: Database, collection: NewCollection): void {
  const { id, path, type, index, seals } = collection;
  refuseRemoved(db, id);
  run(db, 'INSERT INTO paths VALUES (?, ?, ?, ?)', path, id, type, index);
  seals.forEach(({ key, root }, ord) => {
    run(db, 'INSERT INTO seal_roots VALUES (?, ?, ?, ?)', id, ord, key, root);
  });
}

/** Part of a transaction. The record with the higher version counts. Returns whether this one does. */
export function storeDevice(
  db: Database,
  record: DeviceRecord,
  unlock: Bytes | null,
): boolean {
  refuseRemoved(db, record.device);
  return run(
    db,
    `INSERT INTO devices (device, version, verifier, keyring, unlock)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (device) DO UPDATE SET version = excluded.version,
       verifier = excluded.verifier, keyring = excluded.keyring,
       unlock = excluded.unlock
     WHERE excluded.version > version`,
    record.device,
    record.version,
    record.verifier,
    record.keyring,
    unlock,
  ) === 1;
}

/** A removal is permanent. */
function refuseRemoved(db: Database, id: Id): void {
  if (row(db, 'SELECT 1 FROM removed WHERE id = ?', id) !== undefined) {
    throw new Error('this ID was removed');
  }
}

const DEVICE = 'SELECT device, version, verifier, keyring, unlock FROM devices';

export function deviceById(db: Database, device: Id): DeviceRow | undefined {
  return row(db, `${DEVICE} WHERE device = ?`, device);
}

export function deviceByVerifier(
  db: Database,
  verifier: string,
): DeviceRow | undefined {
  return row(db, `${DEVICE} WHERE verifier = ?`, verifier);
}

/** Home only: every root it has for a collection, also for a removed one. */
export function rootsOf(db: Database, collection: Id): CollectionRoots | null {
  const found = row<{ index_root: string }>(
    db,
    'SELECT index_root FROM paths WHERE collection = ?',
    collection,
  );
  if (found === undefined) return null;
  return {
    index: found.index_root,
    seals: rows<{ key: Id; root: string }>(
      db,
      'SELECT key, root FROM seal_roots WHERE collection = ? ORDER BY ord',
      collection,
    ),
  };
}

export function isPathUsed(db: Database, path: string): boolean {
  return row(db, 'SELECT 1 FROM paths WHERE path = ?', path) !== undefined;
}

/** Home only: new records for every device whose keyring `change` alters. `null` leaves one alone. */
export async function changeKeyrings(
  db: Database,
  change: (keyring: Keyring) => KeyringEntry[] | null,
): Promise<HomeDevice[]> {
  const changed: HomeDevice[] = [];
  for (const old of rows<DeviceRow>(db, `${DEVICE} ORDER BY device`)) {
    const { device, version, verifier, unlock } = old;
    if (unlock === null) throw new Error('Home cannot open a device record');
    const keyring = await openKeyring(unlock, old);
    const collections = change(keyring);
    if (collections === null) continue;
    const fields = { device, version: version + 1, verifier };
    const record = await sealKeyring(unlock, fields, {
      ...keyring,
      collections,
    });
    changed.push({ record, unlock });
  }
  return changed;
}

/** Part of a transaction. Afterwards `truncateLog` removes the record from the write-ahead log too. */
export function forgetDevice(db: Database, device: Id): void {
  run(db, 'DELETE FROM devices WHERE device = ?', device);
  run(db, "INSERT OR IGNORE INTO removed VALUES (?, 'device')", device);
}

/** Part of a transaction. Does nothing for an account that the pages do not manage. */
export function grantToOwner(db: Database, collection: Id, person: Id): void {
  run(
    db,
    `INSERT INTO grants (collection, person, access, owner)
     SELECT ?, id, 'write', 1 FROM people WHERE id = ?`,
    collection,
    person,
  );
}

/** `null` when the pages do not manage this collection. */
export function ownerOf(db: Database, collection: Id): Id | null {
  return row<{ person: Id }>(
    db,
    'SELECT person FROM grants WHERE collection = ? AND owner = 1',
    collection,
  )?.person ?? null;
}

/** Part of a transaction. Home keeps the revisions as history and the roots; the ID never returns. */
export function forgetCollection(db: Database, collection: Id): void {
  run(db, "INSERT INTO removed VALUES (?, 'collection')", collection);
  forgetRefused(db, collection);
  forgetCleared(db, collection);
  run(db, 'DELETE FROM objects WHERE collection = ?', collection);
  run(db, 'DELETE FROM replaces WHERE collection = ?', collection);
  run(
    db,
    `UPDATE revisions SET place = 'removed'
     WHERE collection = ? AND place = 'held'`,
    collection,
  );
  run(db, 'DELETE FROM collections WHERE id = ?', collection);
  run(db, 'DELETE FROM grants WHERE collection = ?', collection);
  run(
    db,
    `DELETE FROM conflicts WHERE rev IN
       (SELECT rev FROM revisions WHERE collection = ?)`,
    collection,
  );
}
