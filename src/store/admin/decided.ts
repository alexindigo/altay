// After a restore the full exchange decides about the access of each device (Home-Facade API, 10.1). The pages
// give access to people, so their grants have to follow: otherwise the next change would bring back what was
// taken away.
import type { Id } from '#altay/contract/ids.ts';
import type { Access } from '#altay/contract/revision.ts';
import { type Database, row } from '../database.ts';
import {
  type Grant,
  type PersonRow,
  readGrants,
  readPeople,
  saveGrants,
} from './household.ts';

/** What each device may use now. */
export type Decisions = ReadonlyMap<Id, ReadonlyMap<Id, Access>>;

/** Part of the transaction that stores the decided records. Home only. */
export function followDecisions(db: Database, decisions: Decisions): void {
  const byPerson = new Map<Id, ReadonlyMap<Id, Access>[]>();
  for (const [device, access] of decisions) {
    const person = row<{ person: Id }>(
      db,
      'SELECT person FROM device_details WHERE device = ?',
      device,
    )?.person;
    if (person === undefined) continue;
    byPerson.set(person, [...byPerson.get(person) ?? [], access]);
  }
  saveGrants(db, decidedGrants(readPeople(db), readGrants(db), byPerson));
}

/** `devices`: what the devices of each person may use. Without devices nobody has decided anything. */
export function decidedGrants(
  people: readonly Pick<PersonRow, 'id' | 'role'>[],
  before: readonly Grant[],
  devices: ReadonlyMap<Id, readonly ReadonlyMap<Id, Access>[]>,
): Grant[] {
  const after = people.flatMap(({ id }): Grant[] => {
    const own = before.filter(({ person }) => person === id);
    const decided = devices.get(id);
    if (decided === undefined) return own;
    const collections = new Set(decided.flatMap((one) => [...one.keys()]));
    return [...collections].flatMap((collection) => {
      const access = lowest(decided.map((one) => one.get(collection)));
      if (access === null) return [];
      const owner = access === 'write' &&
        own.some((one) => one.collection === collection && one.owner);
      return [{ collection, person: id, access, owner }];
    });
  });
  return [...new Set([...before, ...after].map(({ collection }) => collection))]
    .flatMap((collection) =>
      withAnOwner(
        people,
        collection,
        after.filter((one) => one.collection === collection),
      )
    );
}

/** One device without access is enough to doubt it. */
function lowest(all: readonly (Access | undefined)[]): Access | null {
  if (all.includes(undefined)) return null;
  return all.includes('read') ? 'read' : 'write';
}

/**
 * A calendar that came back from the Facade has no owner here. Then it is the first person who may change it, or
 * the admin, who can remove it or share it again.
 */
function withAnOwner(
  people: readonly Pick<PersonRow, 'id' | 'role'>[],
  collection: Id,
  grants: Grant[],
): Grant[] {
  if (grants.some(({ owner }) => owner)) return grants;
  const owner =
    people.find(({ id }) =>
      grants.some(({ person, access }) => person === id && access === 'write')
    ) ?? people.find(({ role }) => role === 'admin');
  if (owner === undefined) return grants;
  return [
    ...grants.filter(({ person }) => person !== owner.id),
    { collection, person: owner.id, access: 'write', owner: true },
  ];
}
