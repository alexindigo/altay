// One node of the simulated world: a real store on a real file, its vault and its end of the link, and what the
// checks need to see of it.
import './idle.ts';
import { DatabaseSync } from 'node:sqlite';
import type { Cut, Id, Mark, Position, Run } from '#altay/contract/ids.ts';
import type {
  ClearedMark,
  Keyring,
  Revision,
  State,
} from '#altay/contract/revision.ts';
import type { Bytes } from '#altay/crypto/bytes.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import { FacadeLink } from '#altay/link/facade.ts';
import { HomeLink } from '#altay/link/home.ts';
import { best } from '#altay/store/choose.ts';
import { type Database, migrate, rows } from '#altay/store/database.ts';
import { contains, hasProcessed, type Role } from '#altay/store/log.ts';
import { rolledBack, runsContain } from '#altay/store/link/cuts.ts';
import {
  type Greeting,
  UnexpectedRollback,
} from '#altay/store/link/exchange.ts';
import { FalsePositionError, LinkStore } from '#altay/store/link/link-store.ts';
import type { FalseRemovals } from '#altay/store/link/take-over.ts';
import { markRestored } from '#altay/store/admin/restores.ts';
import type { AllPage } from '#altay/net/link-calls.ts';
import type { PageLimits } from '#altay/store/link/limits.ts';
import {
  type Cuts,
  headOf,
  peerRunsOf,
  readCuts,
} from '#altay/store/link/peer.ts';
import { splitMarks } from '#altay/store/revisions.ts';
import { MIGRATIONS } from '#altay/store/schema.ts';
import { Store } from '#altay/store/store.ts';
import { StoreVault } from '#altay/store/vault.ts';
import { plainContent, QUICK_LOGINS } from '../store/setup.ts';
import type { SimNetwork, SimTime } from './network.ts';

export const PROPS = '@props';

/** The process ended while it worked. */
export class Struck extends Error {}

export type Held = {
  rev: Position;
  name: string;
  kind: Revision['kind'];
  time: number;
  mark: Mark;
  replaces: Mark[];
  uidTag: string | null;
  key: Id;
  shared: number | null;
};

export type Choice = {
  shown: Held | null;
  candidates: Held[];
  conflicts: Held[];
};

export type View = {
  props: Held | null;
  visible: Map<string, Held>;
  hidden: Held[];
};

/** What the store has, read once after each commit. */
export type Picture = {
  held: Map<Id, Map<string, Held[]>>;
  visible: Set<Position>;
  shown: Set<Position>;
  quarantined: Map<Position, Id>;
  archived: Set<Position>;
  /** Edits that apps lost with 412. */
  refused: Map<Position, { learned: number }>;
  devices: Map<Id, string>;
  removedDevices: Set<Id>;
  removedCollections: Set<Id>;
  roots: Map<Id, Id[]>;
  paths: Map<string, Id>;
  /** Deleted conflicts (7.5), and everything that stays replaced because of each, itself too. */
  cleared: Map<Id, Map<Position, Mark[]>>;
};

/** Names are only in the seals, so the world tells them. */
export interface Names {
  nameOf(rev: Position): string;
  unlockOf(device: Id): Bytes | null;
  /** Called after every commit, before anything else runs. `before`: what the node had until then. */
  committed(node: SimNode, before: Picture): void;
  /** Home has accepted the answer to `hello`. `told`: it was rolled back, by what both nodes said. */
  greeted(greeting: Greeting, told: boolean): void;
  /** A page came from the Facade with these positions, and Home has applied it, put it aside or refused it. */
  tookPage(positions: readonly Position[], isRefused: boolean): void;
  /** Home asks the admin whether it was restored, because of this answer. */
  asked(theirs: State): void;
  /** Home has imported everything of the Facade, which said this. It says that `wrong` is not its own. */
  tookOver(
    said: AllPage['removed'] & { records: Id[] },
    wrong: FalseRemovals,
    restored: boolean,
  ): void;
}

let template: string | null = null;

/** A database with all tables and nothing else. Making one takes longer than copying it. */
function templatePath(): string {
  if (template === null) {
    template = `${Deno.makeTempDirSync()}/template.sqlite`;
    const db = new DatabaseSync(template);
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db, MIGRATIONS, 0);
    db.close();
  }
  return template;
}

export function dropTemplate(): void {
  if (template === null) return;
  Deno.removeSync(template.replace(/\/[^/]*$/, ''), { recursive: true });
  template = null;
}

const FILES = ['altay.sqlite', 'altay.sqlite-wal'];

function copyFiles(from: string, to: string): void {
  Deno.mkdirSync(to, { recursive: true });
  for (const name of FILES) {
    try {
      Deno.copyFileSync(`${from}/${name}`, `${to}/${name}`);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
}

export type NodeSetup = {
  role: Role;
  /** All folders of this world. */
  root: string;
  time: SimTime;
  offset: number;
  network: SimNetwork;
  limits: PageLimits;
  names: Names;
};

export class SimNode {
  readonly role: Role;
  store!: Store;
  link!: LinkStore;
  vault!: StoreVault;
  home: HomeLink | null = null;
  facade: FacadeLink | null = null;
  /** Called at the start of the next write, when nothing else can come in between. */
  atNextWrite: (() => void) | null = null;
  /** At which of the next commits the process ends. */
  strikeIn = 0;
  struck = false;
  readonly keyrings = new Map<string, Keyring>();
  readonly #setup: NodeSetup;
  #dir: string;
  #dirs = 0;
  #picture: Picture | null = null;

  constructor(setup: NodeSetup) {
    this.#setup = setup;
    this.role = setup.role;
    this.#dir = this.#newDir();
    Deno.copyFileSync(templatePath(), `${this.#dir}/altay.sqlite`);
    this.#open();
  }

  #newDir(): string {
    const dir = `${this.#setup.root}/${this.role}-${++this.#dirs}-${
      crypto.randomUUID().slice(0, 8)
    }`;
    Deno.mkdirSync(dir);
    return dir;
  }

  clock(): number {
    return this.#setup.time.now + this.#setup.offset;
  }

  #open(): void {
    const { role, limits, network } = this.#setup;
    this.strikeIn = 0;
    this.struck = false;
    const store = this.store = new Store({
      path: `${this.#dir}/altay.sqlite`,
      role,
      clock: () => this.clock(),
      reserve: null,
      catchUpLimit: 2 ** 31 - 1,
      logins: QUICK_LOGINS,
    });
    this.#watch(store);
    this.link = new LinkStore(store, limits);
    this.#watchExchange(this.link);
    this.vault = new StoreVault(store, plainContent);
    this.#picture = null;
    if (role === 'facade') {
      this.facade = new FacadeLink(
        this.link,
        this.#setup.time.timing.steady,
      );
      network.connectFacade(this.facade.handlers, this.facade.listen);
    } else if (this.link.isPaired()) this.startHome();
  }

  startHome(): void {
    const { time, network } = this.#setup;
    this.home = new HomeLink({
      store: this.link,
      ...network.transports(),
      timing: time.timing,
      report: (error) => {
        if (!(error instanceof Struck) && !this.struck) {
          this.reports.push(error);
        }
      },
    });
    this.home.start();
  }

  /** Failures that the table of 8.4 does not explain. */
  readonly reports: unknown[] = [];

  /** Puts the simulated time, the next strike and the picture around a real store. */
  #watch(store: Store): void {
    const { write, commit, setCatchUp } = store;
    store.write = (work) => {
      const start = this.atNextWrite;
      this.atNextWrite = null;
      return write.call(store, (db) => {
        start?.();
        return work(db);
      }) as ReturnType<typeof work>;
    };
    store.commit = (change, options) => {
      let before: Picture | null = null;
      if (this.store === store) {
        if (this.strikeIn > 0 && --this.strikeIn === 0) this.struck = true;
        if (this.struck) throw new Struck();
        before = this.picture;
        this.#picture = null;
      }
      const result = commit.call(store, change, options);
      if (this.store === store && before !== null) {
        this.#setup.names.committed(this, before);
      }
      return result as ReturnType<typeof change>;
    };
    store.setCatchUp = (run) => {
      setCatchUp.call(
        store,
        run && (() => {
          const question = run();
          if (!question.isSoon) return question;
          const over = new AbortController();
          const late = this.#setup.time.timing.wait(5000, over.signal)
            .then(() => false);
          const done = Promise.race([question.done, late])
            .finally(() => over.abort());
          return { done, isSoon: true };
        }),
      );
    };
  }

  #watchExchange(link: LinkStore): void {
    const { takeOver, greeted, putAside, apply } = link;
    const watched = async (
      positions: readonly Position[],
      work: Promise<void>,
    ): Promise<void> => {
      const told = (isRefused: boolean) => {
        if (this.link !== link || this.role !== 'home') return;
        this.#setup.names.tookPage(positions, isRefused);
      };
      try {
        await work;
      } catch (error) {
        if (error instanceof FalsePositionError) told(true);
        throw error;
      }
      told(false);
    };
    link.apply = (page, after, guard) =>
      watched(
        page.entries.map(({ at }) => at),
        apply.call(link, page, after, guard),
      );
    const nothing = () => ({
      devices: [] as Id[],
      collections: [] as Id[],
      cleared: [] as ClearedMark[],
      records: [] as Id[],
    });
    let said = nothing();
    link.greeted = async (theirs, filled, guard) => {
      said = nothing();
      const told = rolledBack(link.state(), theirs);
      try {
        const greeting = await greeted.call(link, theirs, filled, guard);
        if (this.link === link) this.#setup.names.greeted(greeting, told);
        return greeting;
      } catch (error) {
        const asks = error instanceof UnexpectedRollback;
        if (asks && this.link === link) this.#setup.names.asked(theirs);
        throw error;
      }
    };
    link.putAside = async (page, guard) => {
      const positions = 'refused' in page
        ? [...page.revisions, ...page.refused.map(({ revision }) => revision)]
        : [];
      await watched(
        positions.map(({ rev }) => rev),
        putAside.call(link, page, guard),
      );
      if (!('removed' in page)) return;
      said.devices.push(...page.removed.devices);
      said.collections.push(...page.removed.collections);
      said.cleared.push(...page.removed.cleared);
      said.records.push(...page.devices.map(({ device }) => device));
    };
    link.takeOver = async (exchange, guard) => {
      const result = await takeOver.call(link, exchange, guard);
      if (this.link === link && 'merged' in result) {
        const { falseRemovals } = result;
        this.#setup.names.tookOver(said, falseRemovals, exchange.restored);
      }
      return result;
    };
  }

  /**
   * The process ends at once, and a new one starts from the files as they are, or as they were. `isMarked`: they were put
   * back by `altay restore`.
   */
  async restart(files?: string, isMarked = false): Promise<void> {
    const [old, home, facade] = [this.store, this.home, this.facade];
    const dir = this.#newDir();
    copyFiles(files ?? this.#dir, dir);
    if (isMarked) {
      const db = new DatabaseSync(`${dir}/altay.sqlite`);
      markRestored(db, null);
      db.close();
    }
    this.struck = true; // whatever the old process still tries
    this.#dir = dir;
    this.home = null;
    this.facade = null;
    facade?.close();
    const ended = home?.close();
    await ended;
    await old.close();
    this.#open();
  }

  backup(): string {
    const dir = this.#newDir();
    copyFiles(this.#dir, dir);
    return dir;
  }

  async close(): Promise<void> {
    this.facade?.close();
    await this.home?.close();
    await this.store.close();
  }

  // What the checks look at

  look<T>(work: (db: Database) => T): T {
    const { db, close } = this.store.openSnapshot();
    try {
      return work(db);
    } finally {
      close();
    }
  }

  get picture(): Picture {
    return this.#picture ??= this.look((db) => this.#paint(db));
  }

  #paint(db: Database): Picture {
    type Row = Omit<Held, 'replaces' | 'name' | 'uidTag'> & {
      collection: Id;
      place: string;
      replaces: string;
      uidTag: string | null;
    };
    const held: Picture['held'] = new Map();
    const quarantined: Picture['quarantined'] = new Map();
    const archived = new Set<Position>();
    const all = rows<Row>(
      db,
      `SELECT rev, collection, place, kind, time, mark, replaces,
         uid_tag AS uidTag, key, shared FROM revisions ORDER BY id`,
    );
    for (const { collection, place, replaces, ...rest } of all) {
      if (place === 'quarantined') quarantined.set(rest.rev, rest.key);
      if (place === 'removed') archived.add(rest.rev);
      if (place !== 'held') continue;
      const name = this.#setup.names.nameOf(rest.rev);
      const names = held.get(collection) ?? new Map<string, Held[]>();
      held.set(collection, names);
      const list = names.get(name) ?? [];
      names.set(name, list);
      list.push({ ...rest, name, replaces: splitMarks(replaces) });
    }
    const column = <T>(sql: string) =>
      rows<{ v: T }>(db, sql).map(({ v }) => v);
    const removedCollections = new Set(
      column<Id>("SELECT id AS v FROM removed WHERE kind = 'collection'"),
    );
    const cleared: Picture['cleared'] = new Map();
    type MarkRow = { collection: Id; rev: Position; mark: Mark };
    const marks = 'SELECT collection, rev, mark FROM cleared_marks';
    for (const { collection, rev, mark } of rows<MarkRow>(db, marks)) {
      const all = cleared.get(collection) ?? new Map<Position, Mark[]>();
      cleared.set(collection, all);
      all.set(rev, [...all.get(rev) ?? [], mark]);
    }
    const roots: Picture['roots'] = new Map();
    for (
      const { collection, key } of rows<{ collection: Id; key: Id }>(
        db,
        'SELECT collection, key FROM seal_roots ORDER BY ord',
      )
    ) roots.set(collection, [...roots.get(collection) ?? [], key]);
    return {
      held,
      cleared,
      quarantined,
      archived,
      refused: new Map(
        rows<{ rev: Position; learned: number }>(
          db,
          'SELECT rev, learned FROM refused',
        ).map(({ rev, learned }) => [rev, { learned }]),
      ),
      visible: new Set(
        column<Position>('SELECT shown AS v FROM objects WHERE visible = 1'),
      ),
      shown: new Set(
        column<Position>(
          'SELECT shown AS v FROM objects WHERE shown IS NOT NULL',
        ),
      ),
      devices: new Map(
        rows<{ device: Id; keyring: string }>(
          db,
          'SELECT device, keyring FROM devices ORDER BY device',
        ).map(({ device, keyring }) => [device, keyring]),
      ),
      removedDevices: new Set(
        column<Id>("SELECT id AS v FROM removed WHERE kind = 'device'"),
      ),
      removedCollections,
      roots,
      paths: new Map(
        rows<{ path: string; collection: Id }>(
          db,
          'SELECT path, collection FROM paths ORDER BY path',
        ).filter(({ collection }) => !removedCollections.has(collection))
          .map(({ path, collection }) => [path, collection]),
      ),
    };
  }

  /** Opens the keyrings that are new, so that `keyringOf` need not wait. */
  async readKeyrings(): Promise<void> {
    for (const [device, sealed] of this.picture.devices) {
      if (this.keyrings.has(sealed)) continue;
      const unlock = this.#setup.names.unlockOf(device)!;
      const record = this.look((db) =>
        rows<{ version: number; verifier: string }>(
          db,
          'SELECT version, verifier FROM devices WHERE device = ?',
          device,
        )[0]
      );
      const { version, verifier } = record;
      const fields = { device, version, verifier, keyring: sealed };
      this.keyrings.set(sealed, await openKeyring(unlock, fields));
    }
  }

  keyringOf(device: Id): Keyring | null {
    const sealed = this.picture.devices.get(device);
    return sealed === undefined ? null : this.keyrings.get(sealed) ?? null;
  }

  versionOf(device: Id): number {
    return this.look((db) =>
      rows<{ version: number }>(
        db,
        'SELECT version FROM devices WHERE device = ?',
        device,
      )[0].version
    );
  }

  /** Path to collection. */
  accessOf(device: Id): Map<string, Id> {
    const entries = this.keyringOf(device)?.collections ?? [];
    return new Map(entries.map(({ path, id }) => [path, id]));
  }

  access(device: Id, path: string): Id | 401 | 404 | 'not in keyring' {
    if (!this.picture.devices.has(device)) return 401;
    const id = this.accessOf(device).get(path);
    if (id === undefined) return 'not in keyring';
    return this.view(id).props === null ? 404 : id;
  }

  revisions(id: Id, name: string, at = this.picture): Held[] {
    return at.held.get(id)?.get(name) ?? [];
  }

  /** By the rules, and not from what the store remembers. */
  choice(id: Id, name: string, at = this.picture): Choice {
    const cleared = new Set([...at.cleared.get(id)?.values() ?? []].flat());
    const over = new Set<Mark>();
    const isProps = name === PROPS;
    for (const list of at.held.get(id)?.values() ?? []) {
      for (const { replaces, kind, mark } of list) {
        // Only properties replace properties.
        if (isProps && kind !== 'props') continue;
        for (const m of replaces) if (m !== mark) over.add(m);
      }
    }
    const held = this.revisions(id, name, at);
    const last = held.filter(({ mark }) => !over.has(mark));
    const candidates = last.filter(({ mark }) => !cleared.has(mark));
    // And one version of them is always shown.
    const shown = best(candidates) ??
      (isProps ? best(last) ?? best(held) : null);
    const conflicts = candidates.filter((one) =>
      one !== shown && one.kind !== 'deleted'
    );
    return { shown, candidates, conflicts };
  }

  /** What apps see, as the store remembers it. */
  view(id: Id, at = this.picture): View {
    const { visible, shown, held } = at;
    const view: View = { props: null, visible: new Map(), hidden: [] };
    for (const [name, list] of held.get(id) ?? []) {
      for (const one of list) {
        if (visible.has(one.rev)) {
          if (one.kind === 'props') view.props = one;
          else view.visible.set(name, one);
        } else if (shown.has(one.rev) && one.kind === 'item') {
          view.hidden.push(one);
        }
      }
    }
    return view;
  }

  contains(cut: Cut): boolean {
    return this.look((db) => contains(db, cut));
  }

  peerProcessed(cut: Cut): boolean {
    return this.look((db) => hasProcessed(db, cut));
  }

  peerTableContains(cut: Cut): boolean {
    return runsContain(this.look(peerRunsOf) as Run[], cut);
  }

  get head(): Cut {
    return this.look(headOf);
  }

  get cuts(): Cuts {
    return this.look(readCuts);
  }
}
