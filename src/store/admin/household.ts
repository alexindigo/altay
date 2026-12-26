// The people of Home and who may use what.
import type { Id } from '#altay/contract/ids.ts';
import type { Access } from '#altay/contract/revision.ts';
import type { PersonRef, Role } from '#altay/admin/types.ts';
import { type Database, row, rows, run } from '../database.ts';

export type PersonRow = {
  id: Id;
  ord: number;
  name: string;
  username: string;
  role: Role;
  /** Never leaves Home's memory, and is not the password itself. */
  password: string | null;
};

export type Grant = {
  collection: Id;
  person: Id;
  access: Access;
  /** One for each collection, always with the right to change it. */
  owner: boolean;
};

const PERSON = `SELECT p.id, p.ord, p.name, a.username, p.role, p.password
  FROM people p JOIN accounts a ON a.id = p.id`;

/** In the order in which they were added, so the first admin comes first. */
export function readPeople(db: Database): PersonRow[] {
  return rows(db, `${PERSON} ORDER BY p.ord`);
}

export function personById(db: Database, id: Id): PersonRow | undefined {
  return row(db, `${PERSON} WHERE p.id = ?`, id);
}

export function personByUsername(
  db: Database,
  folded: string,
): PersonRow | undefined {
  return row(db, `${PERSON} WHERE p.folded = ?`, folded);
}

/** All calendars and address books that there are: each has an owner. */
export function ownedCollections(db: Database): Id[] {
  return rows<{ collection: Id }>(
    db,
    'SELECT collection FROM grants WHERE owner = 1 ORDER BY collection',
  ).map(({ collection }) => collection);
}

export function hasAdmin(db: Database): boolean {
  return row(db, "SELECT 1 FROM people WHERE role = 'admin'") !== undefined;
}

export function refOf({ id, name, username }: PersonRow): PersonRef {
  return { id, name, username };
}

export function readGrants(db: Database): Grant[] {
  type GrantRow = Omit<Grant, 'owner'> & { owner: 0 | 1 };
  return rows<GrantRow>(
    db,
    'SELECT collection, person, access, owner FROM grants',
  ).map((grant) => ({ ...grant, owner: grant.owner === 1 }));
}

/** Part of a transaction. `grants` is the whole table afterwards. */
export function saveGrants(db: Database, grants: readonly Grant[]): void {
  run(db, 'DELETE FROM grants');
  for (const { collection, person, access, owner } of grants) {
    run(
      db,
      'INSERT INTO grants VALUES (?, ?, ?, ?)',
      collection,
      person,
      access,
      owner ? 1 : 0,
    );
  }
}

/** Gives access to someone who is not the owner, or changes it. Callers refuse the owner before. */
export function withGrant(
  grants: readonly Grant[],
  grant: Omit<Grant, 'owner'>,
): Grant[] {
  return [
    ...withoutGrant(grants, grant.collection, grant.person),
    { ...grant, owner: false },
  ];
}

export function withoutGrant(
  grants: readonly Grant[],
  collection: Id,
  person: Id,
): Grant[] {
  return grants.filter((one) =>
    one.collection !== collection || one.person !== person
  );
}

/** The new owner may change it. The old one loses it, everyone else keeps what they have. */
export function withOwner(
  grants: readonly Grant[],
  collection: Id,
  owner: Id,
): Grant[] {
  return [
    ...withoutGrant(grants, collection, owner).filter((one) =>
      one.collection !== collection || !one.owner
    ),
    { collection, person: owner, access: 'write', owner: true },
  ];
}
