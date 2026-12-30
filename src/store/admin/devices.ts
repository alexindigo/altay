// The phones and computers of the people. Each has its own password, which Home shows once and does not keep.
import type { Id } from '#altay/contract/ids.ts';
import { invalid, Refusal } from '#altay/admin/refusal.ts';
import type {
  Device,
  DeviceKind,
  DeviceView,
  MyDevice,
  MyDeviceView,
  Removal,
} from '#altay/admin/types.ts';
import type { Bytes } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { sealKeyring } from '#altay/crypto/keyring.ts';
import { deviceKeys } from '#altay/crypto/keys.ts';
import { newPassword, parsePassword } from '#altay/crypto/password.ts';
import { deviceById, type HomeDevice } from '../access.ts';
import { type Database, row, rows, run } from '../database.ts';
import type { Store } from '../store.ts';
import { commitAccess, entriesOf } from './change.ts';
import { accessOf } from './collections.ts';
import {
  type Grant,
  personById,
  type PersonRow,
  readGrants,
} from './household.ts';

const KIND_NAMES: Record<DeviceKind, string> = {
  iphone: 'iPhone',
  mac: 'Mac',
  davx5: 'Android phone',
  thunderbird: 'computer',
};

/** `Jun's iPhone`, or `Jun's iPhone 2` when there is one already. */
export function deviceName(
  person: string,
  kind: DeviceKind,
  taken: readonly string[],
): string {
  const name = `${person.split(/\s+/)[0]}'s ${KIND_NAMES[kind]}`;
  let number = 1;
  let free = name;
  while (taken.includes(free)) free = `${name} ${++number}`;
  return free;
}

/** A device that is not stored yet, with a password that nothing else has. */
async function makeDevice(
  db: Database,
  owner: PersonRow,
  grants: Grant[],
): Promise<{ id: Id; password: Bytes; device: HomeDevice }> {
  const id = newId();
  const password = newPassword();
  const { verifier, unlock } = await deviceKeys(password);
  const fields = { device: id, version: 1, verifier };
  const record = await sealKeyring(unlock, fields, {
    account: owner.id,
    username: owner.username,
    collections: entriesOf(db, owner.id, { grants })!,
  });
  return { id, password, device: { record, unlock } };
}

/** Part of the transaction that stores the device. */
function insertDetails(
  db: Database,
  id: Id,
  { person, name, kind }: { person: Id; name: string; kind: DeviceKind },
): void {
  run(
    db,
    `INSERT INTO device_details (device, person, name, kind)
     VALUES (?, ?, ?, ?)`,
    id,
    person,
    name,
    kind,
  );
}

/** The password is only in the answer. */
export async function addDevice(
  store: Store,
  { person, kind, name }: { person: Id; kind: DeviceKind; name: string | null },
): Promise<{ id: Id; password: Bytes }> {
  return await store.write(async (db) => {
    const owner = personById(db, person);
    if (owner === undefined) throw invalid('person');
    const grants = readGrants(db);
    const { id, password, device } = await makeDevice(db, owner, grants);
    const taken = devicesOf(db, person).map(({ name }) => name);
    const details = {
      person,
      kind,
      name: name ?? deviceName(owner.name, kind, taken),
    };
    await commitAccess(store, db, {
      grants,
      devices: [device],
      also: () => insertDetails(db, id, details),
    });
    return { id, password };
  });
}

/**
 * A new password for a device that Home has never seen. `person`: only if it is theirs.
 *
 * To people it is the same device. Here another one takes its name, and the old one is removed for good, because only a
 * removal survives everything (Home-Facade API, sections 6 and 10.1). If the old record got a new password, a Home that
 * is restored from an earlier backup would accept the old one again. It could not open the record of the Facade, and
 * would take all access away from that person.
 */
export async function replaceDevice(
  store: Store,
  old: Id,
  person: Id | null,
): Promise<{ id: Id; password: Bytes }> {
  return await store.write(async (db) => {
    const { name, kind, person: { id: owner } } = deviceOf(db, old, person);
    requireUnseen(db, old);
    const grants = readGrants(db);
    const { id, password, device } = await makeDevice(
      db,
      personById(db, owner)!,
      grants,
    );
    await commitAccess(store, db, {
      grants,
      devices: [device],
      removedDevices: [old],
      before: () => {
        // It can connect while the new password is made.
        requireUnseen(db, old);
        noteRemovals(db, [old], store.clock());
      },
      also: () => insertDetails(db, id, { person: owner, name, kind }),
    });
    return { id, password };
  });
}

function requireUnseen(db: Database, id: Id): void {
  if (deviceIn(db, id).lastSeen !== null) throw new Refusal('in_use');
}

/** Whether somebody typed the password of this device, in any spelling. */
export async function isPasswordOf(
  db: Database,
  id: Id,
  typed: string,
): Promise<boolean> {
  const password = parsePassword(typed);
  if (password === null) return false;
  const { verifier } = await deviceKeys(password);
  return deviceById(db, id)?.verifier === verifier;
}

export async function renameDevice(
  store: Store,
  id: Id,
  name: string,
): Promise<void> {
  await store.write((db) => {
    deviceIn(db, id);
    const rename = 'UPDATE device_details SET name = ? WHERE device = ?';
    store.commit(() => run(db, rename, name, id));
    return Promise.resolve();
  });
}

/** For good: the ID never becomes valid again. */
export async function removeDevice(store: Store, id: Id): Promise<void> {
  await store.write(async (db) => {
    deviceIn(db, id);
    await commitAccess(store, db, {
      grants: readGrants(db),
      removedDevices: [id],
      before: () => noteRemovals(db, [id], store.clock()),
    });
  });
}

// Reading

type DeviceRow = Omit<MyDevice, 'lastSeen'> & {
  lastSeen: number | null;
  person: Id;
  personName: string;
  username: string;
};

const DEVICE = `SELECT d.device AS id, d.name, d.kind,
    last_use(d.device, d.seen) AS lastSeen,
    p.id AS person, p.name AS personName, a.username
  FROM device_details d JOIN people p ON p.id = d.person
  JOIN accounts a ON a.id = p.id`;
/** The ones seen last come first, and new ones before all others. */
const LAST_SEEN =
  'ORDER BY lastSeen IS NOT NULL, lastSeen DESC, d.name, d.device';

function toDevice(
  { person, personName, username, ...device }: DeviceRow,
): Device {
  return { ...device, person: { id: person, name: personName, username } };
}

function withoutPerson({ person: _, ...device }: Device): MyDevice {
  return device;
}

export function deviceIn(db: Database, id: Id): Device {
  const found = row<DeviceRow>(db, `${DEVICE} WHERE d.device = ?`, id);
  if (found === undefined) throw new Refusal('not_found');
  return toDevice(found);
}

/** Someone else's device does not exist here. `person`: `null` for the admin, who may see all. */
export function deviceOf(db: Database, id: Id, person: Id | null): Device {
  const device = deviceIn(db, id);
  if (person !== null && device.person.id !== person) {
    throw new Refusal('not_found');
  }
  return device;
}

/** `null` for one that was removed. */
export function deviceNamed(
  db: Database,
  id: Id,
): Pick<Device, 'id' | 'name'> | null {
  const found =
    'SELECT device AS id, name FROM device_details WHERE device = ?';
  const device = row<Pick<Device, 'id' | 'name'>>(db, found, id);
  return device === undefined ? null : { id: device.id, name: device.name };
}

export function listDevices(db: Database): Device[] {
  return rows<DeviceRow>(db, `${DEVICE} ${LAST_SEEN}`).map(toDevice);
}

export function devicesOf(db: Database, person: Id): Device[] {
  return rows<DeviceRow>(db, `${DEVICE} WHERE p.id = ? ${LAST_SEEN}`, person)
    .map(toDevice);
}

export function deviceIdsOf(db: Database, person: Id): Id[] {
  return devicesOf(db, person).map(({ id }) => id);
}

export async function viewDevice(db: Database, id: Id): Promise<DeviceView> {
  const device = deviceIn(db, id);
  return { ...device, collections: await accessOf(db, device.person.id) };
}

export function myDevices(db: Database, person: Id): MyDevice[] {
  return devicesOf(db, person).map(withoutPerson);
}

export async function viewMyDevice(
  db: Database,
  person: Id,
  id: Id,
): Promise<MyDeviceView> {
  return {
    ...withoutPerson(deviceOf(db, id, person)),
    collections: await accessOf(db, person),
  };
}

// Removals that the Facade has not confirmed

/** Its entry stays in the log until then (8.3). */
const WAITING = `EXISTS (SELECT 1 FROM log WHERE log.type = 'device-removed'
  AND json_extract(log.data, '$.device') = removals.device)`;

/** Part of a transaction, before the devices are gone. What is no longer needed goes away here. */
export function noteRemovals(
  db: Database,
  devices: readonly Id[],
  now: number,
): void {
  run(db, `DELETE FROM removals WHERE NOT ${WAITING}`);
  for (const id of devices) {
    const { name, person } = deviceIn(db, id);
    run(
      db,
      'INSERT OR REPLACE INTO removals VALUES (?, ?, ?, ?, ?, ?)',
      id,
      name,
      person.id,
      person.name,
      person.username,
      now,
    );
  }
}

/** The oldest first. Empty without a Facade, because then there is no log. */
export function pendingRemovals(db: Database): Removal[] {
  type RemovalRow = Omit<Removal, 'person' | 'again'> & {
    person: Id;
    personName: string;
    username: string;
    again: 0 | 1;
  };
  return rows<RemovalRow>(
    db,
    `SELECT device, name, person, person_name AS personName, username,
       time AS removedAt, EXISTS (SELECT 1 FROM device_details d
         WHERE d.person = removals.person AND d.name = removals.name) AS again
     FROM removals WHERE ${WAITING} ORDER BY time, device`,
  ).map(({ person, personName, username, again, ...removal }) => ({
    ...removal,
    person: { id: person, name: personName, username },
    again: again === 1,
  }));
}
