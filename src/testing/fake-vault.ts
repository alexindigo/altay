// A complete `Vault` in memory, for tests of the layers above the store.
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
  MAX_ITEM_BYTES,
  type NewItem,
  type Ref,
  type Result,
  type Session,
  type Vault,
} from '#altay/contract/vault.ts';

type Version = { etag: string; item: NewItem & { uid: string | null } };
type Entry = { name: string; seq: number; shown: Version | null };
type Shelf = {
  id: string;
  type: CollectionType;
  props: Props;
  seq: number;
  entries: Map<string, Entry>;
  /** Every ETag this node ever gave out for the collection. */
  known: Set<string>;
  /** An app showed a token from the future. Its next listing must not be older. */
  lagging: boolean;
  refused: { name: string; item: NewItem }[];
};
type Place = { shelf: Shelf; access: Access };
/** `devices` has the ID of each device by its password. */
type User = { devices: Map<string, string>; places: Map<string, Place> };

export type FakeVaultOptions = {
  /** A Facade cannot create or remove collections. */
  role?: 'home' | 'facade';
  /** Finds the UID, as the real store does with the content layer. */
  uidOf?: (item: NewItem) => string | null;
};

const PATH = /^[a-z0-9-]{1,64}$/;

/** The first `UID` line. Enough for the plain texts of tests. */
export function firstUid(item: NewItem): string | null {
  return /^UID(?:;[^:\r\n]*)?:(.*)$/im.exec(item.body)?.[1].trim() || null;
}

export function defaultProps(displayName: string, type: CollectionType): Props {
  return {
    displayName,
    color: null,
    order: null,
    description: null,
    timezone: null,
    components: type === 'calendar' ? ['VEVENT', 'VTODO'] : [],
  };
}

export class FakeVault implements Vault {
  readonly #users = new Map<string, User>();
  readonly #role: 'home' | 'facade';
  readonly #uidOf: (item: NewItem) => string | null;
  #nextId = 1;
  #clock = 0;
  #view = 1;
  /** Seconds for `retryAfter`, while the peer cannot be reached. */
  #behind: number | null = null;
  #full = false;
  #broken = false;
  /** The edits that `keepRefused` kept. */
  readonly refused: (Ref & { item: NewItem })[] = [];
  /** Logins tried, with a right or a wrong password. */
  unlocks = 0;

  constructor(options: FakeVaultOptions = {}) {
    this.#role = options.role ?? 'home';
    this.#uidOf = options.uidOf ?? firstUid;
  }

  addUser(username: string, password: string): void {
    this.#users.set(username, { devices: new Map(), places: new Map() });
    this.addDevice(username, password);
  }

  /** Another device of the same person. */
  addDevice(username: string, password: string): void {
    this.#user(username).devices.set(password, `d${this.#nextId++}`);
  }

  addCollection(
    username: string,
    type: CollectionType,
    path: string,
    props: Partial<Props> = {},
  ): void {
    const shelf: Shelf = {
      id: `c${this.#nextId++}`,
      type,
      props: { ...defaultProps(path, type), ...props },
      seq: 0,
      entries: new Map(),
      known: new Set(),
      lagging: false,
      refused: [],
    };
    this.#user(username).places.set(path, { shelf, access: 'write' });
  }

  /** The same collection for somebody else. */
  share(from: string, path: string, to: string, access: Access): void {
    const place = this.#user(from).places.get(path);
    if (place === undefined) throw new Error('no such collection');
    this.#user(to).places.set(path, { shelf: place.shelf, access });
  }

  /**
   * From now on the node cannot catch up: an unknown path, or a token with a position it does
   * not have, gives `behind`. After such a token the listings of that collection do so too.
   * `null` ends it.
   */
  setBehind(retryAfter: number | null): void {
    this.#behind = retryAfter;
  }

  setFull(full: boolean): void {
    this.#full = full;
  }

  /** Makes every access fail with an error that must not reach an app or a log. */
  setBroken(broken: boolean): void {
    this.#broken = broken;
  }

  /** All tokens given out so far become invalid, as after pairing again. */
  newView(): void {
    this.#view++;
  }

  unlock(username: string, password: string): Promise<Session | null> {
    this.unlocks++;
    return this.#access(() => {
      const user = this.#users.get(username);
      const device = user?.devices.get(password);
      return user === undefined || device === undefined
        ? null
        : this.#session(username, user, device);
    });
  }

  #user(username: string): User {
    const user = this.#users.get(username);
    if (user === undefined) throw new Error('no such user');
    return user;
  }

  /** What the store does on every access: fails when it is broken, and answers later. */
  #access<T>(work: () => T): Promise<T> {
    return this.#broken
      ? Promise.reject(new Error('secret detail of the store'))
      : Promise.resolve(work());
  }

  #session(username: string, user: User, device: string): Session {
    return {
      device,
      account: `account-${username}`,
      username,
      collections: () =>
        this.#access(() =>
          [...user.places].map(([path, place]) => this.#collection(path, place))
        ),
      collection: (path) =>
        this.#access(() => this.#findCollection(user, path)),
      create: (type, path, props) =>
        this.#access(() => this.#create(user, type, path, props)),
      removeCollection: (path) => this.#access(() => this.#drop(user, path)),
      move: (from, to, source, overwrite) =>
        this.#access(() => this.#move(user, from, to, source, overwrite)),
    };
  }

  #findCollection(
    user: User,
    path: string,
  ): Collection | 'not-found' | Behind {
    const place = user.places.get(path);
    if (place !== undefined) return this.#collection(path, place);
    return this.#behind === null
      ? 'not-found'
      : { kind: 'behind', retryAfter: this.#behind };
  }

  #create(
    user: User,
    type: CollectionType,
    path: string,
    props: Props,
  ): Result {
    if (this.#role === 'facade') return { kind: 'needs-home' };
    if (!PATH.test(path)) return { kind: 'invalid-data' };
    if (user.places.has(path)) return { kind: 'exists' };
    if (this.#full) return { kind: 'storage-full' };
    const shelf: Shelf = {
      id: `c${this.#nextId++}`,
      type,
      props: { ...props },
      seq: 0,
      entries: new Map(),
      known: new Set(),
      lagging: false,
      refused: [],
    };
    user.places.set(path, { shelf, access: 'write' });
    return { kind: 'ok', etag: null, created: true };
  }

  #drop(user: User, path: string): Result {
    if (this.#role === 'facade') return { kind: 'needs-home' };
    const place = user.places.get(path);
    if (place === undefined) return { kind: 'not-found' };
    if (place.access !== 'write') return { kind: 'read-only' };
    for (const { places } of this.#users.values()) {
      for (const [key, other] of places) {
        if (other.shelf === place.shelf) places.delete(key);
      }
    }
    return { kind: 'ok', etag: null, created: false };
  }

  #collection(path: string, { shelf, access }: Place): Collection {
    return {
      path,
      type: shelf.type,
      access,
      props: { ...shelf.props },
      token: this.#token(shelf),
      setProps: (change) =>
        this.#access(() =>
          access === 'write'
            ? this.#setProps(shelf, change)
            : { kind: 'read-only' }
        ),
      list: () =>
        this.#access(() =>
          this.#lag(shelf) ??
            { kind: 'ok', token: this.#token(shelf), items: listed(shelf) }
        ),
      get: (names) =>
        this.#access(() =>
          names.map((name) => itemOf(shelf.entries.get(name)))
        ),
      all: () => this.#access(() => this.#lag(shelf) ?? allItems(shelf)),
      put: (name, item, when) =>
        this.#access(() =>
          access === 'write'
            ? this.#put(shelf, name, item, when)
            : { kind: 'read-only' }
        ),
      remove: (name, when) =>
        this.#access(() =>
          access === 'write'
            ? this.#remove(shelf, name, when)
            : { kind: 'read-only' }
        ),
      keepRefused: (name, item) =>
        Promise.resolve(
          access === 'write'
            ? this.#keepRefused(shelf, path, name, item)
            : { kind: 'not-kept' },
        ),
      changes: (token) => this.#access(() => this.#changes(shelf, token)),
    };
  }

  #setProps(shelf: Shelf, change: Partial<Props>): Result {
    if (this.#full) return { kind: 'storage-full' };
    Object.assign(shelf.props, change, { components: shelf.props.components });
    shelf.seq++;
    return { kind: 'ok', etag: null, created: false };
  }

  /** The real store compares what can be read, and knows older versions too. */
  #keepRefused(
    shelf: Shelf,
    path: string,
    name: string,
    item: NewItem,
  ): Keeping {
    if (this.#broken) return { kind: 'failed', reason: 'Error' };
    if (this.#full) return { kind: 'failed', reason: 'StorageFullError' };
    const isKnown = shelf.entries.get(name)?.shown?.item.body === item.body ||
      shelf.refused.some((one) =>
        one.name === name && one.item.body === item.body
      );
    if (isKnown) return { kind: 'not-kept' };
    shelf.refused.push({ name, item });
    this.refused.push({ path, name, item });
    return { kind: 'kept' };
  }

  #token(shelf: Shelf): string {
    return `urn:altay:sync:1:${shelf.id}:${this.#view}:${shelf.seq}`;
  }

  #lag(shelf: Shelf): Behind | null {
    if (this.#behind === null) shelf.lagging = false;
    return this.#behind !== null && shelf.lagging
      ? { kind: 'behind', retryAfter: this.#behind }
      : null;
  }

  #changes(shelf: Shelf, token: string): Changes {
    const match = /^urn:altay:sync:1:([^:]+):(\d+):(\d+)$/.exec(token);
    if (
      match === null || match[1] !== shelf.id ||
      Number(match[2]) !== this.#view
    ) return { kind: 'invalid-token' };
    const since = Number(match[3]);
    if (since > shelf.seq) {
      shelf.lagging = true;
      return this.#lag(shelf) ?? { kind: 'invalid-token' };
    }
    const newer = [...shelf.entries.values()].filter((entry) =>
      entry.seq > since
    );
    return {
      kind: 'ok',
      token: this.#token(shelf),
      changed: newer.flatMap(({ name, shown }) =>
        shown === null ? [] : [{ name, etag: shown.etag }]
      ),
      removed: newer.filter((entry) => entry.shown === null)
        .map((entry) => entry.name),
    };
  }

  /**
   * Section 11.2 of the Home-Facade API: an ETag that this node never saw belongs to a version
   * that only the other node has, and the write is accepted.
   */
  #allows(shelf: Shelf, shown: Version | null, when: Condition): boolean {
    if (when.token !== undefined && when.token !== this.#token(shelf)) {
      return false;
    }
    if (when.match === '*' && shown === null) return false;
    if (Array.isArray(when.match)) {
      const fits = when.match.some((etag) =>
        etag === shown?.etag || !shelf.known.has(etag)
      );
      if (!fits) return false;
    }
    if (shown === null || when.noneMatch === undefined) return true;
    return when.noneMatch !== '*' && !when.noneMatch.includes(shown.etag);
  }

  #put(
    shelf: Shelf,
    name: string,
    item: NewItem,
    when: Condition,
    leaving?: Entry,
  ): Result {
    const old = shelf.entries.get(name)?.shown ?? null;
    if (!this.#allows(shelf, old, when)) {
      return { kind: 'precondition-failed' };
    }
    if (new TextEncoder().encode(item.body).byteLength > MAX_ITEM_BYTES) {
      return { kind: 'too-large' };
    }
    if (this.#full) return { kind: 'storage-full' };
    const uid = this.#uidOf(item);
    // The base of the edit is not here yet, so nothing here says what the UID should be.
    const ahead = Array.isArray(when.match) &&
      !when.match.includes(old?.etag ?? '');
    if (uid !== null && !ahead) {
      for (const entry of shelf.entries.values()) {
        if (
          entry.name !== name && entry !== leaving &&
          entry.shown?.item.uid === uid
        ) return { kind: 'uid-conflict', name: entry.name };
      }
    }
    if (!ahead && old !== null && old.item.uid !== uid) {
      return { kind: 'uid-changed' };
    }
    const etag = `"r.${++this.#clock}"`;
    shelf.known.add(etag);
    shelf.entries.set(name, {
      name,
      seq: ++shelf.seq,
      shown: { etag, item: { ...item, uid } },
    });
    return { kind: 'ok', etag, created: old === null };
  }

  #remove(shelf: Shelf, name: string, when: Condition): Result {
    const old = shelf.entries.get(name)?.shown ?? null;
    if (!this.#allows(shelf, old, when)) {
      return { kind: 'precondition-failed' };
    }
    if (old === null && !Array.isArray(when.match)) {
      return { kind: 'not-found' };
    }
    shelf.entries.set(name, { name, seq: ++shelf.seq, shown: null });
    return { kind: 'ok', etag: null, created: false };
  }

  #move(
    user: User,
    from: Ref,
    to: Ref,
    source: Condition,
    overwrite: boolean,
  ): Result {
    const start = user.places.get(from.path);
    const goal = user.places.get(to.path);
    const entry = start?.shelf.entries.get(from.name);
    if (!start || !goal || !entry?.shown) return { kind: 'not-found' };
    if (start.access !== 'write' || goal.access !== 'write') {
      return { kind: 'read-only' };
    }
    if (!this.#allows(start.shelf, entry.shown, source)) {
      return { kind: 'precondition-failed' };
    }
    const old = goal.shelf.entries.get(to.name)?.shown ?? null;
    if (old !== null && !overwrite) return { kind: 'exists' };
    const { contentType, body } = entry.shown.item;
    const result = this.#put(
      goal.shelf,
      to.name,
      { contentType, body },
      {},
      entry,
    );
    if (result.kind !== 'ok') return result;
    start.shelf.entries.set(from.name, {
      name: from.name,
      seq: ++start.shelf.seq,
      shown: null,
    });
    return result;
  }
}

function itemOf(entry: Entry | undefined): Item | null {
  return entry?.shown
    ? { name: entry.name, etag: entry.shown.etag, ...entry.shown.item }
    : null;
}

function listed(shelf: Shelf): Listed[] {
  return [...shelf.entries.values()].flatMap(({ name, shown }) =>
    shown === null ? [] : [{ name, etag: shown.etag }]
  );
}

async function* allItems(shelf: Shelf): AsyncGenerator<Item> {
  for (const entry of [...shelf.entries.values()]) {
    const item = itemOf(entry);
    if (item !== null) yield await Promise.resolve(item);
  }
}
