// What a URL stands for.
import type { CollectionType } from '#altay/contract/revision.ts';
import type {
  Collection,
  Item,
  Listed,
  Listing,
  Session,
} from '#altay/contract/vault.ts';
import { DavError } from './http.ts';
import {
  collectionHref,
  homeHref,
  homesHref,
  isCollectionPath,
  itemHref,
  principalHref,
  principalsHref,
  ROOT,
  type Target,
} from './paths.ts';

export type CollectionResource = {
  kind: 'collection';
  collection: Collection;
  /** Read together with the listed members, if there are any. */
  token: string;
};
export type ItemResource = {
  kind: 'item';
  collection: Collection;
  item: Listed & Partial<Item>;
};
export type Resource =
  | { kind: 'discovery'; href: string }
  | { kind: 'root' | 'principals' | 'principal' }
  | { kind: 'homes' | 'home'; type: CollectionType }
  | CollectionResource
  | ItemResource;

export function behind(retryAfter: number): DavError {
  return new DavError(503, null, {
    'retry-after': String(Math.max(1, Math.ceil(retryAfter))),
  });
}

/** Other users are not found, whether they exist or not. */
export function requireOwnUser(session: Session, target: Target): void {
  if ('user' in target && target.user !== session.username) {
    throw new DavError(404);
  }
}

/** `null` when it does not exist. Throws 503 when only the other node may know it. */
export async function findCollection(
  session: Session,
  target: { type: CollectionType; user: string; path: string },
): Promise<Collection | null> {
  if (target.user !== session.username || !isCollectionPath(target.path)) {
    return null;
  }
  const found = await session.collection(target.path);
  if (found === 'not-found') return null;
  if ('kind' in found) throw behind(found.retryAfter);
  return found.type === target.type ? found : null;
}

export async function resolve(
  session: Session,
  target: Target,
): Promise<Resource> {
  if (target.kind === 'unknown') throw new DavError(404);
  requireOwnUser(session, target);
  switch (target.kind) {
    case 'discovery':
      return target;
    case 'homes':
    case 'home':
      return { kind: target.kind, type: target.type };
    case 'collection': {
      const collection = await findCollection(session, target);
      if (collection === null) throw new DavError(404);
      return { kind: 'collection', collection, token: collection.token };
    }
    case 'item': {
      const collection = await findCollection(session, target);
      if (collection === null) throw new DavError(404);
      const [item] = await collection.get([target.name]);
      if (!item) throw new DavError(404);
      return { kind: 'item', collection, item };
    }
    default:
      return { kind: target.kind };
  }
}

/** All items. Throws 503 when an older list would make the app remove or revert events. */
export async function listAll(collection: Collection): Promise<Listing> {
  const listing = await collection.list();
  if (listing.kind === 'behind') throw behind(listing.retryAfter);
  return listing;
}

/** The resource and its direct members. The items and the token are one consistent view. */
export async function withMembers(
  session: Session,
  resource: Resource,
): Promise<Resource[]> {
  switch (resource.kind) {
    case 'root':
      return [
        resource,
        { kind: 'principals' },
        { kind: 'homes', type: 'calendar' },
        { kind: 'homes', type: 'contacts' },
      ];
    case 'principals':
      return [resource, { kind: 'principal' }];
    case 'homes':
      return [resource, { kind: 'home', type: resource.type }];
    case 'home': {
      const all = await session.collections();
      return [
        resource,
        ...all.filter((entry) => entry.type === resource.type)
          .map((collection): Resource => ({
            kind: 'collection',
            collection,
            token: collection.token,
          })),
      ];
    }
    case 'collection': {
      const { collection } = resource;
      const { token, items } = await listAll(collection);
      return [
        { kind: 'collection', collection, token },
        ...items.map((item): Resource => ({ kind: 'item', collection, item })),
      ];
    }
    default:
      return [resource];
  }
}

export function hrefOf(resource: Resource, username: string): string {
  switch (resource.kind) {
    case 'discovery':
      return resource.href;
    case 'root':
      return ROOT;
    case 'principals':
      return principalsHref;
    case 'principal':
      return principalHref(username);
    case 'homes':
      return homesHref(resource.type);
    case 'home':
      return homeHref(resource.type, username);
    case 'collection': {
      const { type, path } = resource.collection;
      return collectionHref(type, username, path);
    }
    case 'item': {
      const { type, path } = resource.collection;
      return itemHref(type, username, path, resource.item.name);
    }
  }
}

const BATCH = 100;

/** Adds the content of items that were only listed. Items deleted meanwhile are left out. */
export async function loadItems(resources: Resource[]): Promise<Resource[]> {
  const loaded: Resource[] = [];
  for (let start = 0; start < resources.length; start += BATCH) {
    loaded.push(...await loadBatch(resources.slice(start, start + BATCH)));
  }
  return loaded;
}

/** All items in `resources` belong to one collection. */
async function loadBatch(resources: Resource[]): Promise<Resource[]> {
  const missing = resources.filter((entry): entry is ItemResource =>
    entry.kind === 'item' && entry.item.body === undefined
  );
  if (missing.length === 0) return resources;
  const items = await missing[0].collection.get(
    missing.map((entry) => entry.item.name),
  );
  const found = new Map(missing.map((entry, at) => [entry, items[at]]));
  return resources.flatMap((entry): Resource[] => {
    const item = entry.kind === 'item' ? found.get(entry) : undefined;
    if (item === undefined) return [entry];
    return item === null ? [] : [{ ...entry as ItemResource, item }];
  });
}
