// The store as the DAV layer sees it. See the Home-Facade API, sections 6 and 12.1.
import type { Content } from '#altay/contract/content.ts';
import type { Id } from '#altay/contract/ids.ts';
import type {
  CollectionType,
  KeyringEntry,
  Props,
} from '#altay/contract/revision.ts';
import {
  type Behind,
  type Collection,
  type Condition,
  NotNowError,
  type Ref,
  type Result,
  type Session,
  type Vault,
} from '#altay/contract/vault.ts';
import { type Bytes, toBase64 } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import { newRoot } from '#altay/crypto/keys.ts';
import { parsePhrase } from '#altay/crypto/password.ts';
import {
  changeKeyrings,
  deviceById,
  deviceByVerifier,
  forgetCollection,
  grantToOwner,
  isPathUsed,
  ownerOf,
  prepareAccess,
} from './access.ts';
import { endAccess } from './admin/change.ts';
import { personById } from './admin/household.ts';
import { BEHIND, describe } from './collection.ts';
import { Draft } from './draft.ts';
import { isSealable, moveItem, toResult } from './edit.ts';
import type { Database } from './database.ts';
import { readNode, saltOf } from './log.ts';
import {
  currentKeyring,
  type Device,
  findPlace,
  openEntry,
  WithoutPropertiesError,
} from './place.ts';
import { StorageFullError, type Store } from './store.ts';

/** A new Facade has nothing to show until its first full exchange ends. Apps get 503. */
export class NotFilledError extends NotNowError {
  override name = 'NotFilledError';
  constructor() {
    super('nothing is here yet');
  }
}

/** The first connection of a device could not be written down, so it does not count. Apps get 503 and come again. */
export class FirstUseError extends NotNowError {
  override name = 'FirstUseError';
  constructor() {
    super('there is no room to note a new device');
  }
}

/** A Facade has none before it is filled. */
function saltForApps(db: Database): Bytes {
  const salt = saltOf(db);
  if (salt === null || readNode(db).filled === 0) throw new NotFilledError();
  return salt;
}

/** `false`: this is the first time, which Home has to store before the device gets in. */
function noteUse(store: Store, db: Database, device: Id): boolean {
  const now = store.clock();
  if (store.role === 'home') return store.lastUse.noteDevice(db, device, now);
  store.usesHere.note(device, now);
  return true;
}

const PATH = /^[a-z0-9-]{1,64}$/;

export type VaultOptions = {
  /** An app has asked for a collection that nobody has removed, and it has no properties. Once for each of them. */
  onWithoutProperties?: () => void;
};

export class StoreVault implements Vault {
  readonly #store: Store;
  readonly #content: Content;

  /** Which collections without properties somebody was told about. */
  readonly #told = new Set<Id>();
  readonly #onWithoutProperties: () => void;

  constructor(
    store: Store,
    content: Content,
    { onWithoutProperties = () => {} }: VaultOptions = {},
  ) {
    this.#store = store;
    this.#content = content;
    this.#onWithoutProperties = onWithoutProperties;
  }

  #tellOnce = (id: Id): void => {
    if (this.#told.has(id)) return;
    this.#told.add(id);
    this.#onWithoutProperties();
  };

  async unlock(
    username: string,
    password: string,
    address = '',
  ): Promise<Session | null> {
    const phrase = parsePhrase(password);
    if (phrase === null || !username.isWellFormed()) return null;
    const store = this.#store;
    const salt = store.look(saltForApps);
    const attempt = { phrase, username, salt, address };
    const { verifier, unlock, settle } = await store.logins.open(attempt);
    const found = await store.read(async (db) => {
      const record = deviceByVerifier(db, verifier);
      if (record === undefined) return null;
      const keyring = await openKeyring(unlock, record);
      if (keyring.username !== username) return null;
      const { account } = keyring;
      const isNoted = noteUse(store, db, record.device);
      return { isNoted, id: record.device, unlock, account, username };
    });
    settle(found !== null);
    if (found === null) return null;
    const { isNoted, ...device } = found;
    if (!isNoted && !this.#storeFirstUse(device.id)) return null;
    return new StoredSession(store, this.#content, device, this.#tellOnce);
  }

  #storeFirstUse(device: string): boolean {
    try {
      return this.#store.storeFirstUse(device);
    } catch (error) {
      throw error instanceof StorageFullError ? new FirstUseError() : error;
    }
  }
}

class StoredSession implements Session {
  readonly device: string;
  readonly account: string;
  readonly username: string;
  readonly #store: Store;
  readonly #content: Content;
  readonly #device: Device;
  readonly #onWithoutProperties: (id: Id) => void;

  constructor(
    store: Store,
    content: Content,
    device: Device,
    onWithoutProperties: (id: Id) => void,
  ) {
    this.#onWithoutProperties = onWithoutProperties;
    this.#store = store;
    this.#content = content;
    this.#device = device;
    this.device = device.id;
    this.account = device.account;
    this.username = device.username;
  }

  /** Reads for an app, and says so when something has no properties. */
  async #look<T>(work: (db: Database) => Promise<T>): Promise<T> {
    try {
      return await this.#store.read(work);
    } catch (error) {
      if (error instanceof WithoutPropertiesError) {
        this.#onWithoutProperties(error.collection);
      }
      throw error;
    }
  }

  collections(): Promise<Collection[]> {
    return this.#look(async (db) => {
      const found: Collection[] = [];
      const keyring = await currentKeyring(db, this.#device);
      for (const entry of keyring.collections) {
        const place = await openEntry(db, entry);
        if (place === null) continue;
        found.push(
          await describe(this.#store, this.#content, this.#device, db, place),
        );
      }
      return found;
    });
  }

  async collection(path: string): Promise<Collection | 'not-found' | Behind> {
    const { catchUps } = this.#store;
    const { asked } = catchUps;
    const found = await this.#find(path);
    if (found !== 'unknown') return found;
    await catchUps.now();
    while (true) {
      // Opening the keyring takes time. What was read before it must still hold after it.
      const settled = catchUps.isSettled(asked);
      const version = this.#version();
      const again = await this.#find(path);
      if (again !== 'unknown') return again;
      if (settled) return 'not-found';
      const isBehind = () => this.#version() === version;
      // Of the paths that no calendar can have, none is worth remembering.
      const noted = PATH.test(path) ? path : '';
      if (catchUps.refuse(this.#device.id, noted, asked, isBehind)) {
        return BEHIND;
      }
    }
  }

  /** Of the device record, which holds the paths. */
  #version(): number | undefined {
    return this.#store.look((db) => deviceById(db, this.#device.id)?.version);
  }

  #find(path: string): Promise<Collection | 'not-found' | 'unknown'> {
    return this.#look(async (db) => {
      const place = await findPlace(db, this.#device, path);
      if (place === 'unknown') return place;
      if (place === 'gone') return 'not-found';
      return await describe(
        this.#store,
        this.#content,
        this.#device,
        db,
        place,
      );
    });
  }

  /** For every device of the account. A path is never used twice, also not after its removal. */
  create(type: CollectionType, path: string, props: Props): Promise<Result> {
    return toResult(async () => {
      if (this.#store.role !== 'home') return { kind: 'needs-home' };
      if (!PATH.test(path) || !isSealable({ kind: 'props', props })) {
        return { kind: 'invalid-data' };
      }
      return await this.#store.write(async (db) => {
        await currentKeyring(db, this.#device); // The device may be gone by now.
        if (isPathUsed(db, path)) return { kind: 'exists' };
        const entry: KeyringEntry = {
          path,
          id: newId(),
          type,
          access: 'write',
          index: toBase64(newRoot()),
          seals: [{ key: newId(), root: toBase64(newRoot()) }],
        };
        const devices = await changeKeyrings(
          db,
          ({ account, collections }) =>
            account === this.account ? [...collections, entry] : null,
        );
        const draft = new Draft(this.#store, db);
        const { access: _, ...collection } = entry;
        const apply = await prepareAccess(this.#store, db, draft, {
          collections: [{ ...collection, props }],
          devices,
        });
        this.#store.commit(() => {
          apply();
          grantToOwner(db, entry.id, this.account);
        });
        return { kind: 'ok', etag: null, created: true };
      });
    });
  }

  /**
   * The owner removes it for everybody. For anyone else only their own access ends, on all their devices
   * (amendment 11 of the API). An account that the pages do not manage has no owners. The entry goes before the new records (8.3). */
  removeCollection(path: string): Promise<Result> {
    return toResult(async () => {
      if (this.#store.role !== 'home') return { kind: 'needs-home' };
      return await this.#store.write(async (db) => {
        const place = await findPlace(db, this.#device, path);
        if (typeof place === 'string') return { kind: 'not-found' };
        const { id, access } = place.entry;
        const owner = ownerOf(db, id);
        if (owner !== null && owner !== this.account) {
          if (personById(db, this.account) === undefined) {
            return { kind: 'read-only' };
          }
          await endAccess(this.#store, db, id, this.account);
          return { kind: 'ok', etag: null, created: false };
        }
        if (access !== 'write') return { kind: 'read-only' };
        const draft = new Draft(this.#store, db);
        draft.add({ type: 'collection-removed', id });
        const devices = await changeKeyrings(db, ({ collections }) => {
          const rest = collections.filter((entry) => entry.id !== id);
          return rest.length < collections.length ? rest : null;
        });
        const apply = await prepareAccess(this.#store, db, draft, { devices });
        this.#store.commit(() => {
          forgetCollection(db, id);
          apply();
        }, { urgent: true });
        return { kind: 'ok', etag: null, created: false };
      });
    });
  }

  move(
    from: Ref,
    to: Ref,
    source: Condition,
    overwrite: boolean,
  ): Promise<Result> {
    return moveItem(this.#store, this.#device, from, to, source, overwrite);
  }
}
