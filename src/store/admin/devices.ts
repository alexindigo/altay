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
import { newId } from '#altay/crypto/ids.ts';
import { sealKeyring } from '#altay/crypto/keyring.ts';
import { newPhrase } from '#altay/crypto/password.ts';
import { type Database, row, rows, run } from '../database.ts';
import { saltOf } from '../log.ts';
import type { Store } from '../store.ts';
import { commitAccess, entriesOf } from './change.ts';
import { accessOf } from './collections.ts';
import { personById, readGrants } from './household.ts';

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

/** The password is only in the answer. */
export async function addDevice(
  store: Store,
  { person, kind, name }: { person: Id; kind: DeviceKind; name: string | null },
): Promise<{ id: Id; password: string }> {
  const { username, salt } = store.look((db) => {
    const owner = personById(db, person);
    if (owner === undefined) throw invalid('person');
    return { username: owner.username, salt: saltOf(db)! };
  });
  const password = newPhrase();
  // Before the write, because it is slow and others want to write too.
  const { verifier, unlock } = await store.logins.open({
    phrase: password,
    username,
    salt,
    address: null,
  });
  return await store.write(async (db) => {
    const owner = personById(db, person);
    // The keys are only for this username.
    if (owner?.username !== username) throw invalid('person');
    const grants = readGrants(db);
    const id = newId();
    const fields = { device: id, version: 1, verifier };
    const record = await sealKeyring(unlock, fields, {
      account: person,
      username: owner.username,
      collections: entriesOf(db, person, { grants })!,
    });
    const taken = devicesOf(db, person).map(({ name }) => name);
    await commitAccess(store, db, {
      grants,
      devices: [{ record, unlock }],
      also: () => {
        run(
          db,
          `INSERT INTO device_details (device, person, name, kind)
           VALUES (?, ?, ?, ?)`,
          id,
          person,
          name ?? deviceName(owner.name, kind, taken),
          kind,
        );
      },
    });
    return { id, password };
  });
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

/** Someone else's device does not exist here. */
export async function viewMyDevice(
  db: Database,
  person: Id,
  id: Id,
): Promise<MyDeviceView> {
  const device = devicesOf(db, person).find((one) => one.id === id);
  if (device === undefined) throw new Refusal('not_found');
  return {
    ...withoutPerson(device),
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
  type RemovalRow = Omit<Removal, 'person'> & {
    person: Id;
    personName: string;
    username: string;
  };
  return rows<RemovalRow>(
    db,
    `SELECT device, name, person, person_name AS personName, username,
       time AS removedAt FROM removals WHERE ${WAITING} ORDER BY time, device`,
  ).map(({ device, name, person, personName, username, removedAt }) => ({
    device,
    name,
    person: { id: person, name: personName, username },
    removedAt,
  }));
}
