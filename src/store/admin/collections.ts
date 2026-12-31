// Calendars and address books as the pages manage them. See the Home-Facade API, section 6.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Access, KeyringEntry, Props } from '#altay/contract/revision.ts';
import type { Result } from '#altay/contract/vault.ts';
import { invalid, Refusal } from '#altay/admin/refusal.ts';
import type {
  AccessRow,
  Collection,
  CollectionRef,
  CollectionView,
  Color,
  Contents,
  NewContents,
} from '#altay/admin/types.ts';
import { shownColor } from '#altay/admin/values.ts';
import { randomBytes, toBase32, toBase64 } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { collectionKeys, newRoot } from '#altay/crypto/keys.ts';
import { propsObject } from '#altay/crypto/tags.ts';
import { isPathUsed, type NewCollection } from '../access.ts';
import { best, type Ranked } from '../choose.ts';
import { type Database, row, rows } from '../database.ts';
import { storeProps, writeProps } from '../edit.ts';
import { openContent, openPlace } from '../place.ts';
import type { Store } from '../store.ts';
import { commitAccess, endAccess, storedCollection } from './change.ts';
import {
  type Grant,
  personById,
  type PersonRow,
  readGrants,
  readPeople,
  refOf,
  withGrant,
} from './household.ts';

/** In the order in which they are named. */
const COMPONENTS = { events: 'VEVENT', tasks: 'VTODO', notes: 'VJOURNAL' };

export type CollectionDraft = {
  name: string;
  color: Color;
  contents: NewContents;
};

/** With its keys and a path that was never used. */
export function draftCollection(
  db: Database,
  { name, color, contents }: CollectionDraft,
): NewCollection {
  const type = contents === 'contacts' ? 'contacts' : 'calendar';
  let path: string;
  do path = newPath(name, type); while (isPathUsed(db, path));
  const props: Props = { ...propsFor(contents), displayName: name, color };
  return {
    id: newId(),
    path,
    type,
    props,
    index: toBase64(newRoot()),
    seals: [{ key: newId(), root: toBase64(newRoot()) }],
  };
}

function propsFor(contents: NewContents): Omit<Props, 'displayName'> {
  return {
    color: null,
    order: null,
    description: null,
    timezone: null,
    components: contents === 'contacts' ? [] : [COMPONENTS[contents]],
  };
}

/** A readable part and 8 random characters, such as `work-k3v9q2mt`. */
export function newPath(name: string, fallback: string): string {
  const readable = name.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').slice(0, 40)
    .replace(/^-+|-+$/g, '');
  return `${readable || fallback}-${toBase32(randomBytes(5))}`;
}

function requireOwner(grants: readonly Grant[], collection: Id): Id {
  const owner = grants.find((one) =>
    one.collection === collection && one.owner
  );
  if (owner === undefined) throw new Refusal('not_found');
  return owner.person;
}

/** Only the owner has access at first. */
export async function createCollection(
  store: Store,
  draft: CollectionDraft & { owner: Id },
): Promise<Id> {
  return await store.write(async (db) => {
    const { owner } = draft;
    if (personById(db, owner) === undefined) throw invalid('owner');
    const collection = draftCollection(db, draft);
    const grant: Grant = {
      collection: collection.id,
      person: owner,
      access: 'write',
      owner: true,
    };
    await commitAccess(store, db, {
      grants: [...readGrants(db), grant],
      collections: [collection],
    });
    return collection.id;
  });
}

export async function changeCollection(
  store: Store,
  id: Id,
  { name, color }: { name?: string; color?: Color },
): Promise<void> {
  await store.write(async (db) => {
    requireOwner(readGrants(db), id);
    const entry = {
      ...storedCollection(db, id),
      id,
      access: 'write' as const,
    };
    const change = {
      ...(name === undefined ? {} : { displayName: name }),
      ...(color === undefined ? {} : { color }),
    };
    if (Object.keys(change).length === 0) return;
    const place = await openPlace(db, entry);
    const result = place === null
      ? await newProps(store, db, entry, change)
      : await writeProps(store, db, place, change);
    if (result.kind !== 'ok') throw invalid('name');
  });
}

/** For a collection that has lost its own ones. What it was for is not known then, so it counts as one for events. */
async function newProps(
  store: Store,
  db: Database,
  entry: KeyringEntry,
  change: Partial<Props>,
): Promise<Result> {
  const keys = await collectionKeys(entry);
  const place = { entry, keys, propsObject: await propsObject(keys.index) };
  return await storeProps(store, db, place, {
    ...propsFor(entry.type === 'contacts' ? 'contacts' : 'events'),
    displayName: entry.path,
    ...change,
  });
}

/** For everyone. Home keeps the content as history. */
export async function removeCollection(store: Store, id: Id): Promise<void> {
  await store.write(async (db) => {
    const grants = readGrants(db);
    requireOwner(grants, id);
    await commitAccess(store, db, {
      grants: grants.filter(({ collection }) => collection !== id),
      removedCollections: [id],
    });
  });
}

/** For what is saved from now on. What is there already stays readable with the old key. */
export async function replaceKey(store: Store, id: Id): Promise<void> {
  await store.write(async (db) => {
    const grants = readGrants(db);
    requireOwner(grants, id);
    const newSeal = { collection: id, key: newId(), root: toBase64(newRoot()) };
    await commitAccess(store, db, { grants, newSeal });
  });
}

function requireShareable(db: Database, collection: Id, person: Id): Grant[] {
  const grants = readGrants(db);
  const owner = requireOwner(grants, collection);
  if (personById(db, person) === undefined) throw new Refusal('not_found');
  if (owner === person) throw new Refusal('is_owner');
  return grants;
}

/** For all devices of this person. */
export async function share(
  store: Store,
  collection: Id,
  person: Id,
  access: Access,
): Promise<void> {
  await store.write(async (db) => {
    const grants = requireShareable(db, collection, person);
    await commitAccess(store, db, {
      grants: withGrant(grants, { collection, person, access }),
    });
  });
}

export async function stopSharing(
  store: Store,
  collection: Id,
  person: Id,
): Promise<void> {
  await store.write(async (db) => {
    const grants = requireShareable(db, collection, person);
    const has = grants.some((one) =>
      one.collection === collection && one.person === person
    );
    if (!has) throw new Refusal('not_found');
    await endAccess(store, db, collection, person);
  });
}

// Reading

/** Also for a removed collection. `null` when Home does not know it. */
export async function describeCollection(
  db: Database,
  id: Id,
): Promise<CollectionRef | null> {
  const known = 'SELECT 1 FROM paths WHERE collection = ?';
  if (row(db, known, id) === undefined) return null;
  const { path, type, ...roots } = storedCollection(db, id);
  const props = await propsOf(db, id, roots);
  return {
    id,
    // Without properties, as when they are still at the Facade after a restore, the path is all there is.
    name: props?.displayName || path,
    color: shownColor(props?.color ?? null),
    contents: type === 'contacts'
      ? ['contacts']
      : calendarContents(props?.components ?? []),
  };
}

/** Without components, as when the properties are not here yet, it counts as one for events. */
export function calendarContents(components: readonly string[]): Contents[] {
  const names = Object.keys(COMPONENTS) as (keyof typeof COMPONENTS)[];
  const found = names.filter((name) => components.includes(COMPONENTS[name]));
  return found.length > 0 ? found : ['events'];
}

/** Those that nobody has removed and that have no properties. That should not happen, and apps wait then (6). */
export async function withoutProperties(
  db: Database,
): Promise<CollectionRef[]> {
  const found: CollectionRef[] = [];
  for (const { collection: id, owner } of readGrants(db)) {
    if (!owner) continue;
    const entry = { ...storedCollection(db, id), id, access: 'write' as const };
    if (await openPlace(db, entry) !== null) continue;
    found.push((await describeCollection(db, id))!);
  }
  return found;
}

async function propsOf(
  db: Database,
  collection: Id,
  roots: Parameters<typeof collectionKeys>[0],
): Promise<Props | null> {
  const versions = rows<Ranked>(
    db,
    `SELECT r.rev, r.kind, r.time FROM revisions r
     LEFT JOIN objects o ON o.collection = r.collection AND o.object = r.object
     WHERE r.collection = ? AND r.kind = 'props' AND r.place <> 'quarantined'
       AND (o.shown IS NULL OR o.shown = r.rev)`,
    collection,
  );
  const shown = best(versions);
  if (shown === null) return null;
  const rev: Position = shown.rev;
  const keys = await collectionKeys(roots);
  return (await openContent(db, { keys }, rev, 'props')).props;
}

const ORDER: Contents[] = ['events', 'tasks', 'notes', 'contacts'];

/** Events, tasks, notes, contacts, and each by name. One with several kinds is where its first kind is. */
export function compareCollections(a: CollectionRef, b: CollectionRef): number {
  return ORDER.indexOf(a.contents[0]) - ORDER.indexOf(b.contents[0]) ||
    a.name.localeCompare(b.name, 'en') || (a.id < b.id ? -1 : 1);
}

/** What one person may use, and nothing about anyone else. Their own ones come first. */
export async function accessOf(db: Database, person: Id): Promise<AccessRow[]> {
  const found: AccessRow[] = [];
  for (const grant of readGrants(db)) {
    if (grant.person !== person) continue;
    const ref = await describeCollection(db, grant.collection);
    if (ref === null) continue;
    found.push({ ...ref, access: grant.access, owned: grant.owner });
  }
  return found.sort((a, b) =>
    Number(b.owned) - Number(a.owned) || compareCollections(a, b)
  );
}

export async function viewCollection(
  db: Database,
  id: Id,
): Promise<CollectionView> {
  const people = readPeople(db);
  const grants = readGrants(db).filter(({ collection }) => collection === id);
  const owner = requireOwner(grants, id);
  const ref = await describeCollection(db, id);
  if (ref === null) throw new Refusal('not_found');
  return {
    ...ref,
    owner: refOf(personIn(people, owner)),
    shares: people.flatMap((person) => {
      const grant = grants.find((one) => one.person === person.id);
      return grant === undefined || grant.owner
        ? []
        : [{ person: refOf(person), access: grant.access }];
    }),
  };
}

function personIn(people: readonly PersonRow[], id: Id): PersonRow {
  return people.find((person) => person.id === id)!;
}

/** By owner, in the order of the people. */
export async function listCollections(db: Database): Promise<Collection[]> {
  const grants = readGrants(db);
  const found: Collection[] = [];
  for (const person of readPeople(db)) {
    const own: Collection[] = [];
    for (const { collection, person: who, owner } of grants) {
      if (!owner || who !== person.id) continue;
      const ref = await describeCollection(db, collection);
      if (ref === null) continue;
      const people = grants.filter((one) => one.collection === collection);
      own.push({ ...ref, owner: refOf(person), people: people.length });
    }
    found.push(...own.sort(compareCollections));
  }
  return found;
}

/** The whole view of everything that a person owns: who loses it when the person is removed. */
export async function ownedBy(
  db: Database,
  person: Id,
): Promise<CollectionView[]> {
  const found: CollectionView[] = [];
  for (const { collection, person: who, owner } of readGrants(db)) {
    if (owner && who === person) {
      found.push(await viewCollection(db, collection));
    }
  }
  return found.sort(compareCollections);
}
