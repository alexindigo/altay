// One collection as one device sees it. See the Home-Facade API, sections 11 and 12.1.
import type { Content } from '#altay/contract/content.ts';
import type { Id, Position } from '#altay/contract/ids.ts';
import type {
  Access,
  CollectionType,
  Props,
} from '#altay/contract/revision.ts';
import {
  type Behind,
  type Changes,
  type Collection,
  type Condition,
  type Item,
  type Keeping,
  type Listed,
  type Listing,
  MAX_ITEM_BYTES,
  type NewItem,
  type Result,
} from '#altay/contract/vault.ts';
import { OpenError } from '#altay/crypto/errors.ts';
import { isItemName, nameObject } from '#altay/crypto/tags.ts';
import { RETRY_AFTER_SECONDS } from './catch-up.ts';
import { type Database, rows } from './database.ts';
import {
  changeProps,
  etagOf,
  isSealable,
  type ItemContent,
  putItem,
  removeItem,
} from './edit.ts';
import {
  AccessLostError,
  type Device,
  findPlace,
  type Open,
  openContent,
} from './place.ts';
import { keepRefused } from './refuse.ts';
import { objectRow, visibleRev } from './revisions.ts';
import type { Store } from './store.ts';
import {
  covers,
  formatToken,
  isAccepted,
  parseToken,
  type Token,
  tokenOf,
} from './token.ts';

export const BEHIND: Behind = {
  kind: 'behind',
  retryAfter: RETRY_AFTER_SECONDS,
};

/** Reads everything the interface promises to have at once, in the view of `db`. */
export async function describe(
  store: Store,
  content: Content,
  device: Device,
  db: Database,
  place: Open,
): Promise<Collection> {
  const { props } = await openContent(db, place, place.propsRev, 'props');
  const token = formatToken(tokenOf(store, db, place.entry.id));
  return new StoredCollection(store, content, device, place, props, token);
}

class StoredCollection implements Collection {
  readonly path: string;
  readonly type: CollectionType;
  readonly access: Access;
  readonly #store: Store;
  readonly #content: Content;
  readonly #device: Device;

  constructor(
    store: Store,
    content: Content,
    device: Device,
    { entry }: Open,
    readonly props: Props,
    readonly token: string,
  ) {
    this.#store = store;
    this.#content = content;
    this.#device = device;
    this.path = entry.path;
    this.type = entry.type;
    this.access = entry.access;
  }

  setProps(change: Partial<Omit<Props, 'components'>>): Promise<Result> {
    return changeProps(this.#store, this.#device, this.path, change);
  }

  async list(): Promise<Listing | Behind> {
    if (await this.#mustWait()) return BEHIND;
    return await this.#store.read(async (db) => {
      const place = await this.#place(db);
      const items: Listed[] = [];
      for (const rev of visibleItems(db, place)) {
        items.push(await listed(db, place, rev));
      }
      const token = formatToken(tokenOf(this.#store, db, place.entry.id));
      return { kind: 'ok', token, items };
    });
  }

  get(names: string[]): Promise<(Item | null)[]> {
    return this.#store.read(async (db) => {
      const place = await this.#place(db);
      const items: (Item | null)[] = [];
      for (const name of names) {
        const rev = await visibleName(db, place, name);
        items.push(rev === null ? null : await openItem(db, place, rev));
      }
      return items;
    });
  }

  async all(): Promise<AsyncIterable<Item> | Behind> {
    return await this.#mustWait() ? BEHIND : this.#each();
  }

  async *#each(): AsyncGenerator<Item> {
    const { db, close } = this.#store.openSnapshot();
    try {
      const place = await this.#place(db);
      for (const rev of visibleItems(db, place)) {
        yield await openItem(db, place, rev);
      }
    } finally {
      close();
    }
  }

  async put(name: string, item: NewItem, when: Condition): Promise<Result> {
    if (this.access !== 'write') return { kind: 'read-only' };
    const content = this.#read(name, item);
    if ('kind' in content) return content;
    const at = { path: this.path, name };
    return await putItem(this.#store, this.#device, at, content, when);
  }

  async keepRefused(name: string, item: NewItem): Promise<Keeping> {
    if (this.access !== 'write') return { kind: 'not-kept' };
    const content = this.#read(name, item);
    if ('kind' in content) return { kind: 'not-kept' };
    const at = { path: this.path, name };
    return await keepRefused(this.#store, this.#device, at, content);
  }

  /** What an app sent, or why it cannot be stored. */
  #read(name: string, { contentType, body }: NewItem): ItemContent | Result {
    if (!isItemName(name) || !body.isWellFormed()) {
      return { kind: 'invalid-data' };
    }
    if (new TextEncoder().encode(body).length > MAX_ITEM_BYTES) {
      return { kind: 'too-large' };
    }
    const found = this.#content.inspect(contentType, body);
    if (found.kind === 'invalid' || found.type !== this.type) {
      return { kind: 'invalid-data' };
    }
    const content = { contentType, uid: found.uid, body };
    // The size is checked later, so an empty body is enough here.
    return isSealable({ kind: 'item', name, ...content, body: '' })
      ? content
      : { kind: 'invalid-data' };
  }

  async remove(name: string, when: Condition): Promise<Result> {
    if (!isItemName(name)) return { kind: 'not-found' };
    const at = { path: this.path, name };
    return await removeItem(this.#store, this.#device, at, when);
  }

  async changes(text: string): Promise<Changes> {
    const token = parseToken(text);
    if (token === null) return { kind: 'invalid-token' };
    const { catchUps } = this.#store;
    const { asked } = catchUps;
    const isBehind = () =>
      !this.#store.look((db) => covers(this.#store, db, token));
    if (
      isBehind() && !await catchUps.now() &&
      catchUps.refuse(this.#device.id, this.path, asked, isBehind)
    ) return BEHIND;
    return await this.#store.read(async (db) => {
      const place = await this.#place(db);
      return await changesSince(this.#store, db, place, token);
    });
  }

  /** For listings without a token: amendments 1 and 2 of the API. The refusals are read after waiting. */
  async #mustWait(): Promise<boolean> {
    const { catchUps } = this.#store;
    return !await catchUps.now() &&
      catchUps.wasRefused(this.#device.id, this.path);
  }

  async #place(db: Database): Promise<Open> {
    const place = await findPlace(db, this.#device, this.path);
    if (typeof place === 'string') throw new AccessLostError();
    return place;
  }
}

function visibleItems(db: Database, place: Open): Position[] {
  return rows<{ shown: Position }>(
    db,
    `SELECT shown FROM objects
     WHERE collection = ? AND visible = 1 AND object <> ? ORDER BY object`,
    place.entry.id,
    place.propsObject,
  ).map(({ shown }) => shown);
}

async function visibleName(
  db: Database,
  { entry, keys }: Open,
  name: string,
): Promise<Position | null> {
  if (!isItemName(name)) return null;
  const object = await nameObject(keys.index, name);
  return visibleRev(objectRow(db, entry.id, object));
}

async function openItem(
  db: Database,
  place: Open,
  rev: Position,
): Promise<Item> {
  const { name, contentType, uid, body } = await openContent(
    db,
    place,
    rev,
    'item',
  );
  return { name, etag: etagOf(db, rev), contentType, uid, body };
}

async function listed(
  db: Database,
  place: Open,
  rev: Position,
): Promise<Listed> {
  const { name, etag } = await openItem(db, place, rev);
  return { name, etag };
}

type Changed = {
  shown: Position | null;
  holder: Position | null;
  visible: 0 | 1;
};

async function changesSince(
  store: Store,
  db: Database,
  place: Open,
  token: Token,
): Promise<Changes> {
  const id: Id = place.entry.id;
  if (!isAccepted(store, db, id, token)) return { kind: 'invalid-token' };
  const changed: Listed[] = [];
  const removed: string[] = [];
  const since = rows<Changed>(
    db,
    `SELECT shown, holder, visible FROM objects
     WHERE collection = ? AND pos > ? AND object <> ? ORDER BY pos`,
    id,
    token.pos,
    place.propsObject,
  );
  for (const { shown, holder, visible } of since) {
    if (visible === 1 && shown !== null) {
      changed.push(await listed(db, place, shown));
      continue;
    }
    const name = await nameIn(db, place, holder);
    // Only a full list can tell the app then.
    if (name === null) return { kind: 'invalid-token' };
    removed.push(name);
  }
  const next = formatToken(tokenOf(store, db, id));
  return { kind: 'ok', token: next, changed, removed };
}

/** `null` when no revision is left that has the name, as after a rejection (9), or it does not open. */
async function nameIn(
  db: Database,
  place: Open,
  holder: Position | null,
): Promise<string | null> {
  if (holder === null) return null;
  try {
    return (await openContent(db, place, holder, 'item', 'deleted')).name;
  } catch (error) {
    if (error instanceof OpenError) return null;
    throw error;
  }
}
