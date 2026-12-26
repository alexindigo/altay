// Every change of access goes through here: the keyrings of all devices follow from the grants, and what
// changes is logged in the order of the Home-Facade API, sections 6 and 8.3, in one transaction.
import type { Id } from '#altay/contract/ids.ts';
import type { KeyringEntry } from '#altay/contract/revision.ts';
import {
  type AccessRecords,
  changeKeyrings,
  forgetCollection,
  forgetDevice,
  type HomeDevice,
  type NewCollection,
  prepareAccess,
  rootsOf,
} from '../access.ts';
import { type Database, row, run } from '../database.ts';
import { Draft } from '../draft.ts';
import type { Store } from '../store.ts';
import {
  type Grant,
  readGrants,
  readPeople,
  saveGrants,
  withoutGrant,
} from './household.ts';

export type NewSeal = { collection: Id; key: Id; root: string };

export type AccessChange = {
  /** Of all people, as they are afterwards. */
  grants: Grant[];
  accounts?: AccessRecords['accounts'];
  collections?: NewCollection[];
  devices?: HomeDevice[];
  removedCollections?: Id[];
  removedDevices?: Id[];
  newSeal?: NewSeal;
  /** Must not fail for lack of space, like everything that is removed (API, section 9). */
  urgent?: boolean;
  /** Rows of the same transaction, while everything is still as it was. */
  before?: () => void;
  /** Other rows of the same transaction. People are there before the grants, devices before their details. */
  also?: () => void;
};

/** Within a write, and the only commit in it. */
export async function commitAccess(
  store: Store,
  db: Database,
  change: AccessChange,
): Promise<void> {
  const { removedCollections = [], removedDevices = [], newSeal } = change;
  const { accounts, collections, devices = [] } = change;
  const changed = await changeKeyrings(db, ({ account, collections }) => {
    const wanted = entriesOf(db, account, change);
    // The keyring of an account that the pages do not know is left alone.
    return wanted === null || sameEntries(wanted, collections) ? null : wanted;
  });
  const kept = changed.filter(({ record }) =>
    !removedDevices.includes(record.device)
  );
  const draft = new Draft(store.run, db);
  for (const id of removedCollections) {
    draft.add({ type: 'collection-removed', id });
  }
  for (const device of removedDevices) {
    draft.add({ type: 'device-removed', device });
  }
  const apply = await prepareAccess(store, db, draft, {
    accounts,
    collections,
    devices: [...kept, ...devices],
  });
  // Every device has the new key when a node begins to use it.
  if (newSeal !== undefined) {
    const { collection, key } = newSeal;
    draft.add({ type: 'key-ready', collection, key });
  }
  const urgent = change.urgent ||
    removedCollections.length + removedDevices.length > 0;
  store.commit(() => {
    change.before?.();
    for (const device of removedDevices) forgetDevice(db, device);
    for (const id of removedCollections) forgetCollection(db, id);
    if (newSeal !== undefined) addSeal(db, newSeal);
    apply();
    change.also?.();
    saveGrants(db, change.grants);
  }, { urgent });
  if (removedDevices.length > 0) store.truncateLog();
}

/** What the keyring of every device of this person has in it. `null` for an account that is no person. */
export function entriesOf(
  db: Database,
  person: Id,
  { grants, collections = [], newSeal }: Pick<
    AccessChange,
    'grants' | 'collections' | 'newSeal'
  >,
): KeyringEntry[] | null {
  const own = grants.filter((grant) => grant.person === person);
  if (own.length === 0 && !readPeople(db).some(({ id }) => id === person)) {
    return null;
  }
  return own.map(({ collection, access }) => {
    const { path, type, index, seals } = collections.find(({ id }) =>
      id === collection
    ) ??
      storedCollection(db, collection);
    const { key, root } = newSeal ?? {};
    const added = newSeal?.collection === collection
      ? [{ key: key!, root: root! }]
      : [];
    const entry = { path, id: collection, type, access, index };
    return { ...entry, seals: [...seals, ...added] };
  }).sort((a, b) => a.id < b.id ? -1 : 1);
}

type Stored = Omit<KeyringEntry, 'access' | 'id'>;

export function storedCollection(db: Database, id: Id): Stored {
  const found = row<Pick<Stored, 'path' | 'type'>>(
    db,
    'SELECT path, type FROM paths WHERE collection = ?',
    id,
  );
  const roots = rootsOf(db, id);
  if (found === undefined || roots === null) {
    throw new Error('a collection without roots');
  }
  return { ...found, ...roots };
}

/** The same access, paths and keys, in any order of the collections. */
export function sameEntries(
  a: readonly KeyringEntry[],
  b: readonly KeyringEntry[],
): boolean {
  const text = (entries: readonly KeyringEntry[]) =>
    entries.map(({ id, path, access, seals }) =>
      [id, path, access, ...seals.map(({ key }) => key)].join(' ')
    ).sort().join('\n');
  return text(a) === text(b);
}

/** Home seals with it from now on, and the Facade once it has processed `key-ready`. */
function addSeal(db: Database, { collection, key, root }: NewSeal): void {
  run(
    db,
    `INSERT INTO seal_roots (collection, ord, key, root)
     SELECT ?, coalesce(max(ord), -1) + 1, ?, ? FROM seal_roots
     WHERE collection = ?`,
    collection,
    key,
    root,
    collection,
  );
  run(db, 'INSERT INTO ready_keys VALUES (?, ?)', key, collection);
}

/** The person no longer has it. Everyone else keeps what they have. */
export async function endOwnAccess(
  store: Store,
  db: Database,
  collection: Id,
  person: Id,
): Promise<void> {
  const grants = withoutGrant(readGrants(db), collection, person);
  await commitAccess(store, db, { grants, urgent: true });
}
