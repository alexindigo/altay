// What Home's administration does to the store, as small as the simulation needs it.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { KeyringEntry, OtherEntry } from '#altay/contract/revision.ts';
import { toBase64 } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { newRoot } from '#altay/crypto/keys.ts';
import {
  type AccessRecords,
  changeKeyrings,
  forgetCollection,
  forgetDevice,
  prepareAccess,
  rootsOf,
} from '#altay/store/access.ts';
import { type Database, row, run } from '#altay/store/database.ts';
import { Draft } from '#altay/store/draft.ts';
import type { Store } from '#altay/store/store.ts';
import { manage, newEntry, type Phone, propsNamed } from '../store/setup.ts';
import type { SimNode } from './node.ts';

/** Where the new record of each device was logged. */
export type Logged = Map<Id, Position>;

type Change = {
  first?: OtherEntry[];
  records?: AccessRecords;
  /** By the account: here every device has its own. */
  keyrings?: (
    account: Id,
    entries: KeyringEntry[],
  ) => KeyringEntry[] | null;
  last?: OtherEntry[];
  also?: (db: Database) => void;
};

async function change(
  store: Store,
  { first = [], records = {}, keyrings, last = [], also }: Change,
): Promise<Logged> {
  return await store.write(async (db) => {
    const draft = new Draft(store, db);
    for (const entry of first) draft.add(entry);
    const changed = keyrings === undefined ? [] : await changeKeyrings(
      db,
      ({ account, collections }) => keyrings(account, collections),
    );
    const devices = [...records.devices ?? [], ...changed];
    const apply = await prepareAccess(store, db, draft, {
      ...records,
      devices,
    });
    for (const entry of last) draft.add(entry);
    store.commit(() => {
      also?.(db);
      apply();
    });
    return new Map(
      draft.entries.flatMap((entry) =>
        entry.type === 'device' ? [[entry.record.device, entry.at]] : []
      ),
    );
  });
}

/** The pages know it too, so that Home notes when it is used. */
export async function addDevice(node: SimNode, phone: Phone): Promise<Logged> {
  const { store } = node;
  const logged = await change(store, { records: { devices: [phone] } });
  await manage(node, phone);
  return logged;
}

export async function removeDevice(store: Store, device: Id): Promise<void> {
  await change(store, {
    first: [{ type: 'device-removed', device }],
    also: (db) => forgetDevice(db, device),
  });
  store.truncateLog();
}

export function setCollections(
  store: Store,
  account: Id,
  entries: KeyringEntry[],
): Promise<Logged> {
  return change(store, {
    keyrings: (one) => one === account ? entries : null,
  });
}

/** For every device. */
export async function addCollection(
  store: Store,
  path: string,
  before: (id: Id) => void,
): Promise<{ id: Id; logged: Logged }> {
  const entry = newEntry(path);
  before(entry.id);
  const { access: _, ...collection } = entry;
  const logged = await change(store, {
    records: { collections: [{ ...collection, props: propsNamed(path) }] },
    keyrings: (_, entries) => [...entries, entry],
  });
  return { id: entry.id, logged };
}

export function removeCollection(store: Store, id: Id): Promise<Logged> {
  return change(store, {
    first: [{ type: 'collection-removed', id }],
    keyrings: (_, entries) => {
      const rest = entries.filter((entry) => entry.id !== id);
      return rest.length < entries.length ? rest : null;
    },
    also: (db) => forgetCollection(db, id),
  });
}

/** All new keyrings, and then `key-ready` (section 6). */
export async function replaceKey(store: Store, id: Id): Promise<void> {
  const seal = { key: newId(), root: toBase64(newRoot()) };
  await change(store, {
    keyrings: (_, entries) =>
      entries.some((entry) => entry.id === id)
        ? entries.map((entry) =>
          entry.id === id ? { ...entry, seals: [...entry.seals, seal] } : entry
        )
        : null,
    last: [{ type: 'key-ready', collection: id, key: seal.key }],
    also: (db) => {
      run(
        db,
        `INSERT INTO seal_roots SELECT ?, max(ord) + 1, ?, ? FROM seal_roots
         WHERE collection = ?`,
        id,
        seal.key,
        seal.root,
        id,
      );
      run(db, 'INSERT INTO ready_keys VALUES (?, ?)', seal.key, id);
    },
  });
}

export function entryOf(db: Database, id: Id): KeyringEntry {
  const { path, type } = row<Pick<KeyringEntry, 'path' | 'type'>>(
    db,
    'SELECT path, type FROM paths WHERE collection = ?',
    id,
  )!;
  return { ...rootsOf(db, id)!, id, path, type, access: 'write' };
}
