// Adding, changing and removing people. A password arrives here already hashed.
import type { Id } from '#altay/contract/ids.ts';
import { invalid, Refusal } from '#altay/admin/refusal.ts';
import type {
  Color,
  Person,
  PersonView,
  RemovePerson,
  Role,
} from '#altay/admin/types.ts';
import { foldUsername } from '#altay/admin/values.ts';
import { newId } from '#altay/crypto/ids.ts';
import { type Database, row, run } from '../database.ts';
import type { Store } from '../store.ts';
import { commitAccess } from './change.ts';
import {
  accessOf,
  type CollectionDraft,
  draftCollection,
  ownedBy,
} from './collections.ts';
import { deviceIdsOf, devicesOf, noteRemovals } from './devices.ts';
import {
  type Grant,
  hasAdmin,
  personById,
  personByUsername,
  readGrants,
  readPeople,
  refOf,
  withOwner,
} from './household.ts';
import { endSessions } from './sessions.ts';

export type NewAccount = {
  name: string;
  username: string;
  password: string | null;
};

const CALENDAR_COLOR: Color = '#226cd3';
const CONTACTS_COLOR: Color = '#b96b16';

/** `Jun` for `Jun Vale`. */
export function firstName(name: string): string {
  return name.split(/\s+/)[0];
}

function addressBookOf(name: string): CollectionDraft {
  return {
    name: `${firstName(name)}'s contacts`,
    color: CONTACTS_COLOR,
    contents: 'contacts',
  };
}

/** With a calendar and an address book. */
export async function addMember(
  store: Store,
  account: NewAccount,
): Promise<Id> {
  return await store.write((db) =>
    addPerson(store, db, account, 'member', {
      name: `${firstName(account.name)}'s calendar`,
      color: CALENDAR_COLOR,
    })
  );
}

/** Only while there is no admin, whoever else asks at the same time. */
export async function addFirstAdmin(
  store: Store,
  account: NewAccount,
  calendar: { name: string; color: Color },
): Promise<Id> {
  return await store.write((db) => {
    if (hasAdmin(db)) throw new Refusal('setup_done');
    return addPerson(store, db, account, 'admin', calendar);
  });
}

async function addPerson(
  store: Store,
  db: Database,
  { name, username, password }: NewAccount,
  role: Role,
  calendar: { name: string; color: Color },
): Promise<Id> {
  const folded = foldUsername(username);
  if (personByUsername(db, folded) !== undefined) {
    throw new Refusal('username_taken', { field: 'username' });
  }
  const id = newId();
  const collections = [
    draftCollection(db, { ...calendar, contents: 'events' }),
    draftCollection(db, addressBookOf(name)),
  ];
  const grants = collections.map((one): Grant => ({
    collection: one.id,
    person: id,
    access: 'write',
    owner: true,
  }));
  await commitAccess(store, db, {
    grants: [...readGrants(db), ...grants],
    accounts: [{ id, username }],
    collections,
    also: () => {
      run(
        db,
        `INSERT INTO people (id, ord, name, folded, role, password)
         SELECT ?, coalesce(max(ord), 0) + 1, ?, ?, ?, ? FROM people`,
        id,
        name,
        folded,
        role,
        password,
      );
    },
  });
  return id;
}

/** What someone who changes their own password has proven, and the session that goes on. */
export type Proof = { password: string | null; session: Id };

/** Part of a transaction. Nobody stays signed in with the old one, except the session `keep`. */
export function replacePassword(
  db: Database,
  id: Id,
  password: string,
  keep: Id | null = null,
): void {
  run(db, 'UPDATE people SET password = ? WHERE id = ?', password, id);
  endSessions(db, id, keep);
}

/** A new password ends the sessions of this person, except the one in `own`. */
export async function changePerson(
  store: Store,
  id: Id,
  { name, password }: { name?: string; password?: string },
  own: Proof | null = null,
): Promise<void> {
  await store.write((db) => {
    store.commit(() => {
      const person = personById(db, id);
      if (person === undefined) throw new Refusal('not_found');
      // The admin or `altay password` may have set another one since it was checked.
      if (own !== null && own.password !== person.password) {
        throw new Refusal('bad_password', { field: 'current' });
      }
      if (name !== undefined) {
        run(db, 'UPDATE people SET name = ? WHERE id = ?', name, id);
      }
      if (password !== undefined) {
        replacePassword(db, id, password, own?.session);
      }
    });
    return Promise.resolve();
  });
}

/** With their devices, their sessions and what they own, except what is handed over. Returns the devices. */
export async function removePerson(
  store: Store,
  id: Id,
  { handOver }: RemovePerson,
): Promise<Id[]> {
  return await store.write(async (db) => {
    const people = readPeople(db);
    const person = people.find((one) => one.id === id);
    if (person === undefined) throw new Refusal('not_found');
    const admins = people.filter(({ role }) => role === 'admin');
    if (person.role === 'admin' && admins.length === 1) {
      throw new Refusal('last_admin');
    }
    const before = readGrants(db);
    const owned = before.filter((one) => one.owner && one.person === id)
      .map(({ collection }) => collection);
    const given = new Set(handOver.map(({ collection }) => collection));
    const possible = given.size === handOver.length &&
      handOver.every(({ collection, owner }) =>
        owned.includes(collection) && owner !== id &&
        people.some((one) => one.id === owner)
      );
    if (!possible) throw invalid('handOver');
    const removedCollections = owned.filter((one) => !given.has(one));
    const handed = handOver.reduce(
      (grants, { collection, owner }) => withOwner(grants, collection, owner),
      before,
    );
    const removedDevices = deviceIdsOf(db, id);
    await commitAccess(store, db, {
      grants: handed.filter((one) =>
        one.person !== id && !removedCollections.includes(one.collection)
      ),
      removedCollections,
      removedDevices,
      urgent: true,
      also: () => {
        run(db, 'DELETE FROM people WHERE id = ?', id);
        run(db, 'DELETE FROM accounts WHERE id = ?', id);
      },
      before: () => noteRemovals(db, removedDevices, store.clock()),
    });
    return removedDevices;
  });
}

// Reading

export function listPeople(db: Database): Person[] {
  return readPeople(db).map((person) => ({
    ...refOf(person),
    role: person.role,
    devices: deviceIdsOf(db, person.id).length,
  }));
}

export async function viewPerson(db: Database, id: Id): Promise<PersonView> {
  const person = personById(db, id);
  if (person === undefined) throw new Refusal('not_found');
  return {
    ...refOf(person),
    role: person.role,
    hasPassword: person.password !== null,
    devices: devicesOf(db, id),
    collections: await accessOf(db, id),
    owned: await ownedBy(db, id),
  };
}

export function countPeople(db: Database): number {
  return row<{ count: number }>(db, 'SELECT count(*) AS count FROM people')!
    .count;
}
