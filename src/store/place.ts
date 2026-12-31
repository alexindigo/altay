// What one device may open. Its keys are derived for one call and then dropped. See the Home-Facade API,
// section 6.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Keyring, KeyringEntry, Plain } from '#altay/contract/revision.ts';
import { NotNowError } from '#altay/contract/vault.ts';
import type { Bytes } from '#altay/crypto/bytes.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import { type CollectionKeys, collectionKeys } from '#altay/crypto/keys.ts';
import { openRevision } from '#altay/crypto/revision.ts';
import { propsObject } from '#altay/crypto/tags.ts';
import { deviceById } from './access.ts';
import { type Database, row } from './database.ts';
import { isRemoved } from './import.ts';
import { loadRevision, objectRow, visibleRev } from './revisions.ts';

/** A device whose password was right. Lives as long as one request. */
export type Device = {
  readonly id: Id;
  readonly unlock: Bytes;
  readonly account: Id;
  readonly username: string;
};

export type Open = {
  entry: KeyringEntry;
  keys: CollectionKeys;
  /** The object of the properties. It is not an item. */
  propsObject: string;
  propsRev: Position;
};

/**
 * The device or its access was taken away during the request. Never answer with an empty list then, and
 * never as if the item did not exist: the app would delete what it has, or forget an edit.
 */
export class AccessLostError extends NotNowError {
  override name = 'AccessLostError';
  constructor() {
    super('access was taken away');
  }
}

/** A collection that nobody has removed has no properties. That should not happen. Apps come again later. */
export class WithoutPropertiesError extends NotNowError {
  override name = 'WithoutPropertiesError';
  constructor(readonly collection: Id) {
    super('a collection has no properties');
  }
}

/** The keyring as it is stored now. Throws when the device was removed, so nothing can go on without it. */
export async function currentKeyring(
  db: Database,
  device: Device,
): Promise<Keyring> {
  const record = deviceById(db, device.id);
  if (record === undefined) throw new AccessLostError();
  return await openKeyring(device.unlock, record);
}

/** `unknown`: not in the keyring. `gone`: it was removed, and the keyring does not say so yet. */
export async function findPlace(
  db: Database,
  device: Device,
  path: string,
): Promise<Open | 'unknown' | 'gone'> {
  const keyring = await currentKeyring(db, device);
  const entry = keyring.collections.find((one) => one.path === path);
  return entry === undefined ? 'unknown' : await openEntry(db, entry) ?? 'gone';
}

/**
 * For an app. `null` when the collection was removed. Throws when it has no properties, though nobody has removed it: an
 * app that hears that a calendar is gone deletes it with all that is in it (amendment 38).
 */
export async function openEntry(
  db: Database,
  entry: KeyringEntry,
): Promise<Open | null> {
  if (isRemoved(db, entry.id)) return null;
  const place = await openPlace(db, entry);
  if (place === null) throw new WithoutPropertiesError(entry.id);
  return place;
}

/** `null` without properties. */
export async function openPlace(
  db: Database,
  entry: KeyringEntry,
): Promise<Open | null> {
  const keys = await collectionKeys(entry);
  const object = await propsObject(keys.index);
  const propsRev = visibleRev(objectRow(db, entry.id, object));
  if (propsRev === null) return null;
  return { entry, keys, propsObject: object, propsRev };
}

/** Throws when it does not open. The item must not look deleted then. */
export async function openContent<K extends Plain['kind']>(
  db: Database,
  { keys }: Pick<Open, 'keys'>,
  rev: Position,
  ...kinds: K[]
): Promise<Extract<Plain, { kind: K }>> {
  const revision = loadRevision(db, rev);
  if (revision === null) throw new Error('a revision is missing');
  const plain = await openRevision(keys, revision);
  if (!(kinds as string[]).includes(plain.kind)) {
    throw new Error('a revision of the wrong kind');
  }
  return plain as Extract<Plain, { kind: K }>;
}

/** The newest key that every device has. The first one is always ready. */
export function sealingKey(db: Database, { seals }: KeyringEntry): Id {
  const ready = seals.findLast(({ key }) =>
    row(db, 'SELECT 1 FROM ready_keys WHERE key = ?', key) !== undefined
  );
  return (ready ?? seals[0]).key;
}
