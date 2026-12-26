// The only view of the store that the DAV layer has: no SQL, no keys, no link.
// See the Home-Facade API, section 12.1.
import type { Access, CollectionType, Props } from './revision.ts';

/**
 * Any call can fail with it: there is no answer now, but later there will be one. An app must not take that for
 * a wrong password or an empty list, because it would then delete what it has.
 */
export class NotNowError extends Error {
  override name = 'NotNowError';
}

export interface Vault {
  unlock(username: string, password: string): Promise<Session | null>;
}

export interface Session {
  /** One app on one device, with a password of its own. */
  readonly device: string;
  readonly account: string;
  readonly username: string;
  collections(): Promise<Collection[]>;
  /** `behind`: the path is unknown here, and the other node may know it. */
  collection(path: string): Promise<Collection | 'not-found' | Behind>;
  create(type: CollectionType, path: string, props: Props): Promise<Result>;
  removeCollection(path: string): Promise<Result>;
  move(
    from: Ref,
    to: Ref,
    source: Condition,
    overwrite: boolean,
  ): Promise<Result>;
}

export interface Collection {
  readonly path: string;
  readonly type: CollectionType;
  readonly access: Access;
  readonly props: Props;
  /** Also the value of `getctag`. */
  readonly token: string;
  setProps(change: Partial<Omit<Props, 'components'>>): Promise<Result>;
  /** One consistent view. `behind`: an older list would make the app remove or revert events. */
  list(): Promise<Listing | Behind>;
  /** `null` for each name that does not exist. */
  get(names: string[]): Promise<(Item | null)[]>;
  /** For queries over the whole collection. `behind` as for `list`. */
  all(): Promise<AsyncIterable<Item> | Behind>;
  put(name: string, item: NewItem, when: Condition): Promise<Result>;
  remove(name: string, when: Condition): Promise<Result>;
  changes(token: string): Promise<Changes>;
}

export type Listing = { kind: 'ok'; token: string; items: Listed[] };

export type Behind = { kind: 'behind'; retryAfter: number };

export type Changes =
  | { kind: 'ok'; token: string; changed: Listed[]; removed: string[] }
  | { kind: 'invalid-token' }
  | Behind;

/** `etag` is the complete header value, with its quotes. */
export type Listed = { name: string; etag: string };
export type Item = Listed & {
  contentType: string;
  uid: string | null;
  body: string;
};
export type NewItem = { contentType: string; body: string };
export type Ref = { path: string; name: string };

export type Condition = {
  match?: '*' | string[];
  noneMatch?: '*' | string[];
  token?: string;
};

export type Result =
  | { kind: 'ok'; etag: string | null; created: boolean }
  | { kind: 'uid-conflict'; name: string }
  | {
    kind:
      | 'precondition-failed'
      | 'not-found'
      | 'exists'
      | 'read-only'
      | 'needs-home'
      | 'too-large'
      | 'storage-full'
      | 'invalid-data'
      | 'uid-changed';
  };

export const MAX_ITEM_BYTES = 5 * 1024 * 1024;
