// Real stores in temporary folders, with a clock that tests move.
import type { Content } from '#altay/contract/content.ts';
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import type {
  Access,
  CollectionRoots,
  CollectionType,
  KeyringEntry,
  Plain,
  Props,
  Revision,
} from '#altay/contract/revision.ts';
import type {
  Collection,
  Item,
  Listing,
  NewItem,
  Result,
  Session,
} from '#altay/contract/vault.ts';
import { type Bytes, toBase64 } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { sealKeyring } from '#altay/crypto/keyring.ts';
import {
  collectionKeys,
  deviceKeys,
  newRoot,
  phraseKey,
} from '#altay/crypto/keys.ts';
import { sealRevision } from '#altay/crypto/revision.ts';
import { newPhrase } from '#altay/crypto/password.ts';
import {
  type HomeDevice,
  storeDevice,
  writeAccess,
} from '#altay/store/access.ts';
import type { CatchUp } from '#altay/store/catch-up.ts';
import { choose, type Held } from '#altay/store/choose.ts';
import { type Database, row, rows, run } from '#altay/store/database.ts';
import { applyDraft, Draft } from '#altay/store/draft.ts';
import { importRevisions } from '#altay/store/import.ts';
import type { Role } from '#altay/store/log.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import { loadRevision, splitMarks } from '#altay/store/revisions.ts';
import { Store, type StoreOptions } from '#altay/store/store.ts';
import { StoreVault } from '#altay/store/vault.ts';

export const DAY = 24 * 60 * 60 * 1000;
export const USER = 'zo\u00eb';

export class Clock {
  time = Date.UTC(2026, 11, 26);
  readonly now = () => this.time;
  tick(ms = 1000): void {
    this.time += ms;
  }
}

/** Enough for the texts of `event`. The real one is another part of Altay. */
export const plainContent = {
  inspect(contentType: string, body: string) {
    if (!body.startsWith('BEGIN:')) return { kind: 'invalid', reason: 'no' };
    const contact = contentType.startsWith('text/vcard');
    return {
      kind: 'ok',
      type: contact ? 'contacts' : 'calendar',
      uid: /^UID:(.*)$/m.exec(body)?.[1] ?? null,
      component: contact ? 'VCARD' : 'VEVENT',
    };
  },
} as Content;

export function event(uid: string | null, text = ''): NewItem {
  const line = uid === null ? '' : `UID:${uid}\n`;
  return {
    contentType: 'text/calendar; charset=utf-8',
    body: `BEGIN:VEVENT\n${line}SUMMARY:${text}\nEND:VEVENT\n`,
  };
}

export function propsNamed(displayName: string): Props {
  return {
    displayName,
    color: null,
    order: null,
    description: null,
    timezone: null,
    components: ['VEVENT'],
  };
}

export type NodeOptions = {
  role?: Role;
  clock?: Clock;
  reserve?: Reserve | null;
  catchUpLimit?: number;
  /** Instead of the cheap ones. */
  logins?: StoreOptions['logins'];
  report?: (error: unknown) => void;
  dir?: string;
  /** As in real use. Otherwise nothing waits for the disk, which only a power cut could tell. */
  durable?: boolean;
};

/** Cheap derivations. The salt is the same everywhere, so a phone can be made before the store that gets it. */
export const QUICK_LOGINS = {
  costs: { phrase: { N: 2, r: 1, p: 1 }, memory: { N: 2, r: 1, p: 1 } },
  salt: new Uint8Array(32).fill(7),
};

/** One store, its vault and its folder. Without a reserve unless a test wants one. */
/** A peer that can be asked at any time. */
export const asking = (run: () => Promise<boolean>): CatchUp => () => ({
  done: run(),
  isSoon: true,
});

export class TestNode {
  readonly dir: string;
  readonly clock: Clock;
  readonly role: Role;
  store: Store;
  readonly #options: NodeOptions;
  #disposed = false;

  constructor(options: NodeOptions = {}) {
    this.#options = options;
    this.dir = options.dir ?? Deno.makeTempDirSync();
    this.clock = options.clock ?? new Clock();
    this.role = options.role ?? 'home';
    this.store = this.#open();
  }

  #open(): Store {
    const store = new Store({
      path: this.path,
      role: this.role,
      clock: this.clock.now,
      reserve: this.#options.reserve ?? null,
      catchUpLimit: this.#options.catchUpLimit,
      report: this.#options.report,
      logins: this.#options.logins ?? QUICK_LOGINS,
    });
    if (!this.#options.durable) {
      store.write((db) => {
        db.exec('PRAGMA synchronous = OFF');
        return Promise.resolve();
      });
    }
    return store;
  }

  get path(): string {
    return `${this.dir}/altay.sqlite`;
  }

  get vault(): StoreVault {
    return new StoreVault(this.store, plainContent);
  }

  /** As after the process ended and started again. */
  async restart(): Promise<void> {
    await this.store.close();
    this.store = this.#open();
  }

  /** A copy of the whole database. Returns its file, which goes with the folder. */
  backUp(): Promise<string> {
    const file = `${this.dir}/${newId()}.backup`;
    return this.store.write((db) => {
      const done = 'PRAGMA wal_checkpoint(TRUNCATE)';
      const left = row<{ busy: number }>(db, done);
      if (left?.busy !== 0) throw new Error('somebody still reads');
      Deno.copyFileSync(this.path, file);
      return Promise.resolve(file);
    });
  }

  /** As after an admin put the backup in the place of the database. */
  async restore(file: string): Promise<void> {
    await this.store.close();
    Deno.copyFileSync(file, this.path);
    this.store = this.#open();
  }

  /** Changes the database behind the back of the rules. */
  async sql(
    text: string,
    ...params: (string | number | Bytes)[]
  ): Promise<void> {
    await this.store.write((db) =>
      Promise.resolve(
        this.store.commit(() => {
          run(db, text, ...params);
        }),
      )
    );
  }

  read<T>(work: (db: Database) => T): Promise<T> {
    return this.store.read((db) => Promise.resolve(work(db)));
  }

  /** Pairing belongs to the link. This is what it leaves behind, on a new store. */
  async pair(catchUp: CatchUp | null = null): Promise<void> {
    await this.sql(
      'UPDATE node SET paired = 1, filled = 1, pruned = seq, salt = ?',
      QUICK_LOGINS.salt,
    );
    this.store.setCatchUp(catchUp);
  }

  async held(collection?: string): Promise<Revision[]> {
    return await this.read((db) =>
      rows<{ rev: Position }>(
        db,
        `SELECT rev FROM revisions
         WHERE place = 'held' AND collection = coalesce(?, collection)
         ORDER BY id`,
        collection ?? null,
      ).map(({ rev }) => loadRevision(db, rev)!)
    );
  }

  /** The peer has processed the log of this node up to `seq`. */
  async confirm(seq = Number.MAX_SAFE_INTEGER): Promise<void> {
    await this.store.write((db) =>
      Promise.resolve(this.store.commit(() => {
        run(
          db,
          `UPDATE revisions SET shared = ? WHERE shared IS NULL AND rev IN
             (SELECT rev FROM log WHERE seq <= ? AND rev IS NOT NULL)`,
          this.clock.now(),
          seq,
        );
        run(db, 'DELETE FROM log WHERE seq <= ?', seq);
      }))
    );
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    await this.store.close();
    if (this.#options.dir === undefined) {
      Deno.removeSync(this.dir, { recursive: true });
    }
  }
}

export type Phone = { password: string; account: string } & HomeDevice;

export function newEntry(
  path: string,
  access: Access = 'write',
  type: CollectionType = 'calendar',
): KeyringEntry {
  return {
    path,
    id: newId(),
    type,
    access,
    index: toBase64(newRoot()),
    seals: [{ key: newId(), root: toBase64(newRoot()) }],
  };
}

export async function newPhone(
  collections: KeyringEntry[],
  account = newId(),
  username = USER,
): Promise<Phone> {
  const phrase = newPhrase();
  const { costs, salt } = QUICK_LOGINS;
  const key = await phraseKey({ phrase, username }, salt, costs.phrase);
  const { verifier, unlock } = await deviceKeys(key);
  const fields = { device: newId(), version: 1, verifier };
  const record = await sealKeyring(unlock, fields, {
    account,
    username,
    collections,
  });
  return { password: phrase, account, record, unlock };
}

/** The next version of a phone's record. */
export async function withCollections(
  phone: Phone,
  collections: KeyringEntry[],
): Promise<Phone> {
  const { account, unlock } = phone;
  const { device, version, verifier } = phone.record;
  const record = await sealKeyring(
    unlock,
    { device, version: version + 1, verifier },
    { account, username: USER, collections },
  );
  return { ...phone, record };
}

export async function addToHome(
  node: TestNode,
  entries: KeyringEntry[],
  phones: Phone[],
): Promise<void> {
  await writeAccess(node.store, {
    collections: entries.map(({ access: _, ...entry }) => ({
      ...entry,
      props: propsNamed(entry.path),
    })),
    devices: phones,
  });
}

/** The pages know this phone, which Home has already. It was never used. */
export async function manage(
  node: Pick<TestNode, 'store'>,
  { account, record: { device } }: Phone,
): Promise<void> {
  await writeAccess(node.store, {
    accounts: [{ id: account, username: `zoe-${account}` }],
  });
  await node.store.write((db) =>
    Promise.resolve(
      node.store.commit(() => {
        run(
          db,
          `INSERT INTO people SELECT ?, coalesce(max(ord), 0) + 1, 'Zoe', ?,
             'member', NULL FROM people`,
          account,
          account,
        );
        run(
          db,
          `INSERT INTO device_details VALUES (?, ?, 'Phone', 'davx5', NULL)`,
          device,
          account,
        );
      }),
    )
  );
}

/** What the pages say about it. */
export function lastSeen(
  node: Pick<TestNode, 'store'>,
  { record: { device } }: { record: Pick<HomeDevice['record'], 'device'> },
): { known: number | null; onDisk: number | null } | undefined {
  const found = node.store.look((db) =>
    row<{ known: number | null; onDisk: number | null }>(
      db,
      `SELECT last_use(device, seen) AS known, seen AS onDisk
       FROM device_details WHERE device = ?`,
      device,
    )
  );
  return found && { ...found };
}

/** What the link does with a device record of Home. */
export async function giveDevice(
  node: TestNode,
  { record }: Phone,
): Promise<void> {
  await node.store.write((db) =>
    Promise.resolve(node.store.commit(() => {
      storeDevice(db, record, null);
    }))
  );
}

export async function login(node: TestNode, phone: Phone): Promise<Session> {
  const session = await node.vault.unlock(USER, phone.password);
  if (session === null) throw new Error('the password was refused');
  return session;
}

export async function open(
  node: TestNode,
  phone: Phone,
  path: string,
): Promise<Collection> {
  const found = await (await login(node, phone)).collection(path);
  if (typeof found === 'string' || 'kind' in found) {
    throw new Error('no such collection');
  }
  return found;
}

export type Single = {
  node: TestNode;
  phone: Phone;
  entry: KeyringEntry;
  work: () => Promise<Collection>;
};

/** A Home without a Facade, with one phone and one calendar. */
export async function single(options: NodeOptions = {}): Promise<Single> {
  const node = new TestNode(options);
  const entry = newEntry('work');
  const phone = await newPhone([entry]);
  await addToHome(node, [entry], [phone]);
  return { node, phone, entry, work: () => open(node, phone, 'work') };
}

export type Pair = {
  home: TestNode;
  facade: TestNode;
  clock: Clock;
  phone: Phone;
  entry: KeyringEntry;
  atHome: () => Promise<Collection>;
  atFacade: () => Promise<Collection>;
} & AsyncDisposable;

/** Home and Facade that know each other, with the link down and one calendar on both. */
export async function pair(): Promise<Pair> {
  const clock = new Clock();
  const home = new TestNode({ clock });
  const facade = new TestNode({ clock, role: 'facade' });
  await home.pair();
  await facade.pair();
  const entry = newEntry('work');
  const phone = await newPhone([entry]);
  await addToHome(home, [entry], [phone]);
  await giveDevice(facade, phone);
  await send(home, facade);
  return {
    home,
    facade,
    clock,
    phone,
    entry,
    atHome: () => open(home, phone, 'work'),
    atFacade: () => open(facade, phone, 'work'),
    [Symbol.asyncDispose]: async () => {
      await home[Symbol.asyncDispose]();
      await facade[Symbol.asyncDispose]();
    },
  };
}

/** A version as a Facade can make it that follows no rule about positions. Nothing stores it. */
export async function sealAt(
  rev: Position,
  roots: CollectionRoots & { id: Id },
  name: string,
  item: NewItem,
  { replaces, time }: { replaces: Mark[]; time: number },
): Promise<Revision> {
  return await sealRevision(
    await collectionKeys(roots),
    { collection: roots.id, rev, key: roots.seals.at(-1)!.key, replaces, time },
    { kind: 'item', name, uid: uidIn(item), ...item },
  );
}

const uidIn = ({ body }: NewItem): string | null =>
  /^UID:(.*?)\r?$/m.exec(body)?.[1] ?? null;

/**
 * Somebody who took over the Facade writes a version that says that it replaces all these. It is so old that it loses.
 * Returns its position.
 */
export async function forge(
  { store }: { store: Store },
  roots: CollectionRoots & { id: Id },
  name: string,
  item: NewItem,
  replaces: Mark[],
): Promise<Position> {
  const plain = { kind: 'item', name, uid: uidIn(item), ...item } as const;
  const [rev] = await forgeAll({ store }, roots, [{ plain, replaces }]);
  return rev;
}

/** Any versions, in one transaction, and older than everything. The last key is used. */
export async function forgeAll(
  { store }: { store: Store },
  roots: CollectionRoots & { id: Id },
  versions: readonly { plain: Plain; replaces: Mark[] }[],
): Promise<Position[]> {
  return await store.write(async (db) => {
    const draft = new Draft(store, db);
    const { key } = roots.seals.at(-1)!;
    const keys = await collectionKeys(roots);
    const made: Position[] = [];
    for (const { plain, replaces } of versions) {
      const edit = { collection: roots.id, key, replaces, time: 1 };
      const { revision } = await draft.seal(keys, edit, plain);
      made.push(revision.rev);
    }
    store.commit(() => applyDraft(store, db, draft, store.clock()));
    return made;
  });
}

/** Everything `from` holds arrives at `to`, and `from` learns that. */
export async function send(from: TestNode, to: TestNode): Promise<void> {
  await importRevisions(to.store, await from.held());
  await from.confirm();
}

export async function exchange({ home, facade }: Pair): Promise<void> {
  await send(home, facade);
  await send(facade, home);
}

/** Fails when the answer is not `ok`. Returns the ETag. */
export function etagOf(result: Result): string {
  if (result.kind !== 'ok') throw new Error(`refused: ${result.kind}`);
  return result.etag ?? '';
}

export async function listOf(collection: Collection): Promise<Listing> {
  const listing = await collection.list();
  if (listing.kind === 'behind') throw new Error('behind');
  return listing;
}

/** Name and ETag of everything apps see. */
export async function shownIn(
  collection: Collection,
): Promise<Record<string, string>> {
  const { items } = await listOf(collection);
  return Object.fromEntries(
    items.map(({ name, etag }) => [name, etag] as const).sort(),
  );
}

export async function allOf(collection: Collection): Promise<Item[]> {
  const items = await collection.all();
  if ('kind' in items) throw new Error('behind');
  return await Array.fromAsync(items);
}

type HeldRow = Omit<Held, 'replaces' | 'uidTag'> & {
  replaces: string;
  uid_tag: string | null;
};

export function heldIn(db: Database, collection: string): Held[] {
  return rows<HeldRow>(
    db,
    `SELECT object, rev, mark, kind, time, replaces, uid_tag FROM revisions
     WHERE collection = ? AND place = 'held'`,
    collection,
  ).map(({ replaces, uid_tag: uidTag, ...rest }) => ({
    ...rest,
    uidTag,
    replaces: splitMarks(replaces),
  }));
}

/** Every mark of the deleted conflicts of a collection. */
export function clearedIn(db: Database, collection: string): string[] {
  return rows<{ mark: string }>(
    db,
    'SELECT mark FROM cleared_marks WHERE collection = ?',
    collection,
  ).map(({ mark }) => mark);
}

/** The conflicts of a collection by the pure rules, as positions. */
export async function conflictsIn(
  node: TestNode,
  collection: string,
): Promise<string[]> {
  const { conflicts } = await node.read((db) =>
    choose(heldIn(db, collection), clearedIn(db, collection))
  );
  return conflicts.map(({ rev }) => rev).sort();
}

/** What the store keeps beside the revisions must be what the pure rules say. For one collection, or for all. */
export async function requireConsistent(
  node: TestNode,
  only?: string,
): Promise<void> {
  await node.read((db) => {
    type Row = { object: string; shown: string | null; visible: number };
    const ids = rows<{ id: string }>(
      db,
      'SELECT id FROM collections WHERE id = coalesce(?, id)',
      only ?? null,
    );
    for (const { id } of ids) {
      const { shown, visible, hidden, conflicts } = choose(
        heldIn(db, id),
        clearedIn(db, id),
      );
      const lost = node.role === 'home'
        ? [...hidden, ...conflicts]
          .map(({ rev }) => rev).sort()
        : [];
      const noted = rows<{ rev: string }>(
        db,
        `SELECT c.rev FROM conflicts c JOIN revisions r ON r.rev = c.rev
         WHERE r.collection = ? ORDER BY c.rev`,
        id,
      ).map(({ rev }) => rev);
      if (noted.join() !== lost.join()) {
        throw new Error('the noted conflicts are not the right ones');
      }
      const stored = rows<Row>(
        db,
        'SELECT object, shown, visible FROM objects WHERE collection = ?',
        id,
      );
      const byObject = new Map(stored.map((one) => [one.object, one]));
      for (const object of new Set([...shown.keys(), ...byObject.keys()])) {
        const one = byObject.get(object);
        const wants = shown.get(object)?.rev ?? null;
        const seen = visible.has(object) ? 1 : 0;
        if ((one?.shown ?? null) !== wants || (one?.visible ?? 0) !== seen) {
          throw new Error('the stored choice is not the right one');
        }
      }
    }
    if (rows(db, 'PRAGMA foreign_key_check').length > 0) {
      throw new Error('a broken reference');
    }
  });
}

/** Every table as text, to see that nothing changed. */
export function dump(node: TestNode): Promise<string> {
  return node.read((db) => {
    const names = rows<{ name: string }>(
      db,
      "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
    );
    return JSON.stringify(
      names.map(({ name }) => [name, rows(db, `SELECT * FROM ${name}`)]),
    );
  });
}

/** Takes the properties of a collection away behind the back of the rules, which never do that. */
export function loseProps(store: Store, collection: Id): void {
  store.commitNow((db) => {
    const these = `SELECT rev FROM revisions
      WHERE collection = ? AND kind = 'props'`;
    run(
      db,
      `UPDATE objects SET shown = NULL, holder = NULL, visible = 0
       WHERE shown IN (${these})`,
      collection,
    );
    run(db, `DELETE FROM log WHERE rev IN (${these})`, collection);
    run(db, `DELETE FROM revisions WHERE rev IN (${these})`, collection);
  });
}

export type { Bytes };
