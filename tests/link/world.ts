// Home, Facade, phones, clocks and the network, moved to the real code from the model of the protocol. Outside
// the nodes the world remembers what really happened, so that the checks can judge what apps are shown.
import { idle, seedRandom } from './idle.ts';
import type { Cut, Id, Mark, Position } from '#altay/contract/ids.ts';
import type {
  ClearedMark,
  Plain,
  RefusedEntry,
  Revision,
  State,
} from '#altay/contract/revision.ts';
import type {
  Collection,
  NewItem,
  Result,
  Session,
} from '#altay/contract/vault.ts';
import type {
  AllPage,
  ChangesResponse,
  HelloResponse,
} from '#altay/net/link-calls.ts';
import { clean } from '#altay/store/clean.ts';
import { clearConflictsBefore } from '#altay/store/cleared.ts';
import { rows } from '#altay/store/database.ts';
import { StoredPairing } from '#altay/store/link/keep.ts';
import {
  type Exchange,
  type Greeting,
  readExchange,
} from '#altay/store/link/exchange.ts';
import type { FalseRemovals } from '#altay/store/link/take-over.ts';
import { confirmRestore } from '#altay/store/admin/restores.ts';
import { isAhead, readNode, type Role } from '#altay/store/log.ts';
import { AccessLostError } from '#altay/store/place.ts';
import { splitMarks } from '#altay/store/revisions.ts';
import { NotFilledError } from '#altay/store/vault.ts';
import { OpenError } from '#altay/crypto/errors.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import {
  event,
  forge,
  forgeAll,
  newPhone,
  type Phone as Secret,
  USER,
} from '../store/setup.ts';
import * as admin from './admin.ts';
import {
  checkKeyrings,
  checkPropsStay,
  checkRemovedDevices,
  checkSameState,
  checkSettled,
  checkUses,
  isKeyLost,
  judgeListing,
} from './checks.ts';
import {
  checkCleared,
  checkClearing,
  checkConflictsCleared,
  checkNothingLeft,
  checkNotTooEarly,
  seenByApps,
} from './cleared.ts';
import { EVERY_MS, LINGER_MS, MOST_TURNS_AFTER } from '#altay/link/home.ts';
import { DISTANCE_MS } from '#altay/link/timing.ts';
import { seqOf } from '#altay/store/link/cuts.ts';
import { describe, SimNetwork, SimTime } from './network.ts';
import {
  type Held,
  type Names,
  type Picture,
  PROPS,
  SimNode,
  Struck,
} from './node.ts';
import { random, type Step } from './steps.ts';

export const DAY = 86_400_000;
export const KEEP = 180 * DAY;

export type Config = {
  seed: number;
  /** For the fixed cases: no clock offsets, all phones careful, two entries per page. */
  plain?: boolean;
  /** With the wake signal. Otherwise in half of the random runs. */
  wakes?: boolean;
};

/** What a Facade answers that somebody has broken into. It is correctly paired. */
export type Attack = {
  hello?: (answer: HelloResponse) => HelloResponse;
  /** The first page. */
  all?: (page: AllPage) => void;
  changes?: (page: ChangesResponse) => void;
};

export type Failure = { code: string; detail: string };

/** What really happened to one revision, kept outside the nodes. */
export type Truth = {
  rev: Position;
  node: Role;
  id: Id;
  name: string;
  kind: string;
  time: number;
  /** World clock. */
  written: number;
  invalid: boolean;
  /** Home could not read it, because its key was lost (9). */
  unreadable: boolean;
  /** Versions its author built on. */
  knew: ReadonlySet<Position>;
  /** What it says that it replaces, also when that is a lie. */
  names: ReadonlySet<Mark>;
  acked: boolean;
  /** Home has had it, as far as Home itself can know. */
  atHome: boolean;
  /** The present Facade has had it. */
  atFacade: boolean;
  /** World clock: since when both nodes have had it. */
  met: number | null;
  /** An allowed exception. */
  lost: string | null;
  /** Clock of the last restored backup that lacked it. */
  missing: number | null;
  /** A restored Home lacked it, perhaps only for a while. */
  wasLost: boolean;
  /** The present Facade removed it because of its age. */
  cleaned: boolean;
  /**
   * The clean-up of some Facade once removed it, and nothing that knew it was left there. Otherwise it is only as true as
   * what was left: when that is lost, nobody follows this one any more.
   */
  expired: boolean;
  mark: Mark;
  uid: string | null;
  /** Home deleted it as a conflict (7.5). */
  cleared: {
    revision: Held;
    /** What was shown instead. More than one if a restored Home did it again. */
    winners: Position[];
    /** What Home had under that name then. */
    others: Set<Position>;
    /** The present Facade knows. */
    atFacade: boolean;
  } | null;
};

/** An edit that got 412 and was kept (amendment 14). */
export type Refused = {
  rev: Position;
  id: Id;
  invalid: boolean;
  /** Home had it, and the backup that was put back did not. */
  missing: boolean;
  /** When Home learned of it, by its own clock. `null` when it does not have it. */
  learned: number | null;
  /** No node has it any more, and the design allows that. */
  lost: string | null;
};

export type Copy = {
  etag: string | null;
  uid: string;
  dirty: 'no' | 'new' | 'edit' | 'deleted';
};

export type PhonePath = {
  token: string | null;
  /** The collection of the token. */
  id: Id | null;
  items: Map<string, Copy>;
  /** Revisions the phone was shown, or wrote after its last listing. */
  seen: Map<string, Map<Position, 'listing' | 'write'>>;
};

export type Phone = {
  index: number;
  device: Id;
  at: Role;
  /** Sends conditions and tokens. */
  careful: boolean;
  paths: Map<string, PhonePath>;
  /** A request that has no answer yet. */
  wait: object | null;
  /** Listings and 404s received. */
  answers: number;
  fullLists: number;
};

type Backup = {
  files: string;
  clock: number;
  pairing: number;
  known: ReadonlySet<Id>;
  had: ReadonlySet<Position>;
};

/** An access change the admin made. */
export type Grant = {
  device: Id;
  id: Id;
  gives: boolean;
  at: Position;
  /** The present Facade has a record that includes it. */
  reached: boolean;
  /** Case 4 of 10.1 took it back, and the web UI says so. */
  listed: boolean;
};

/** What a write is about to create. */
type Writing = {
  name: (kind: string) => string;
  base: (kind: string) => Position[];
  invalid: boolean;
  created: Position[];
};

const PATHS = ['p0', 'p1', 'p2'];
const START = Date.UTC(2026, 11, 26);

export const revOf = (etag: string) => etag.slice(1, etag.indexOf('~'));

const refusedAt = (revision: Revision): RefusedEntry => ({
  type: 'refused',
  device: newId(),
  revision,
});

/** The last entry of a page of the log. */
export function addAhead(page: ChangesResponse, revision: Revision): void {
  page.entries.push({ at: revision.rev, type: 'revision', revision });
  page.through = page.head = revision.rev;
}

export class World implements Names {
  readonly time = new SimTime(START);
  readonly network: SimNetwork;
  readonly hasWake: boolean;
  home!: SimNode;
  facade!: SimNode;
  readonly phones: Phone[] = [];
  readonly truth = new Map<Position, Truth>();
  readonly failures: Failure[] = [];
  readonly counts = new Map<string, number>();
  readonly removedDevices = new Set<Id>();
  readonly known: Record<Role, Set<Id>> = {
    home: new Set(),
    facade: new Set(),
  };
  /** Devices this Facade has had. */
  readonly had = new Set<Id>();
  /** Devices that got in somewhere at least once. */
  readonly used = new Set<Id>();
  /** Collections the admin gave up, with the reason. */
  readonly given = new Map<Id, string>();
  readonly grants: Grant[] = [];
  readonly refused = new Map<Position, Refused>();
  readonly trace: string[] = [];
  readonly root = Deno.makeTempDirSync();
  /** What somebody who controls the Facade does, for the tests that say it exactly. */
  attack: Attack | null = null;
  readonly #config: Config;
  readonly #secrets = new Map<Id, Secret>();
  /** Which grants a device record, named by its sealed keyring, stands for. */
  readonly #records = new Map<string, Grant[]>();
  /** What each node had after its last commit. */
  readonly #present: Record<Role, Set<Position>> = {
    home: new Set(),
    facade: new Set(),
  };
  /** The deleted conflicts that each node knows, after its last commit. */
  readonly #marked: Record<Role, Set<Position>> = {
    home: new Set(),
    facade: new Set(),
  };
  /** False marks that were ever sent. */
  readonly #forged = new Set<Position>();
  /** The present Facade ran out of space, and its history became shorter. */
  #wasShortened = false;
  /** After an expected restore Home believes everything, so there are no lies then. */
  #believes = false;
  /** A full exchange has begun without a reason, and has not ended yet. */
  #isNeedless = false;
  /** Files of Home were put back by hand, and no exchange has followed. */
  #isPutBack = false;
  /** How often the Facade still says that Home was rolled back when it was not. */
  #lies = 0;
  /** How many more pages of the Facade have a version at a position that Home will use itself. */
  #falsePositions = 0;
  readonly #claimed = new Set<Position>();
  readonly #lied = new WeakSet<State>();
  /** The last question of Home comes from such a lie. */
  #wasLiedTo = false;
  /** What Home had removed at the last `hello`. */
  #removedBefore: ReadonlySet<Id> = new Set();
  /** Everything that was wrongly said to be removed, and devices that nobody has added. */
  readonly #slandered = new Set<Id>();
  #devices: Map<Id, string> = new Map();
  #merged: string | null = null;
  #decided = 'null';
  #writing: Writing | null = null;
  readonly #backups: Backup[] = [];
  readonly #usedPaths = new Set<string>();
  /** Short names for the trace. */
  readonly #labels = new Map<string, string>();
  #pairing = 1;
  #serial = 0;
  readonly #offsets: Record<Role, number>;
  readonly #pageSize: number;
  readonly #random: () => number;

  private constructor(config: Config) {
    this.#config = config;
    const next = this.#random = random(config.seed ^ 0x2545f491);
    const list = [0, 0, 0, 5000, -5000, 3_600_000, -DAY, DAY];
    const offset = () => config.plain ? 0 : list[next() % list.length];
    this.#offsets = { home: offset(), facade: offset() };
    this.#pageSize = config.plain ? 2 : 1 + next() % 4;
    this.hasWake = config.wakes ??
      (!config.plain && random(config.seed ^ 0x3c6ef372)() % 2 === 0);
    this.network = new SimNetwork({
      isInvalid: (rev) =>
        (this.truth.get(rev) ?? this.refused.get(rev))?.invalid ?? false,
      lieInHello: (answer) =>
        this.attack?.hello?.(answer) ?? this.#lieInHello(answer),
      lieInAll: (page, isFirst) => {
        if (!isFirst) return;
        if (this.attack?.all) this.attack.all(page);
        else if (!this.#believes) this.#lieInAll(page);
        if (this.#takesFalsePosition()) {
          const one = this.revisionAhead(1);
          // Home may have used the position when the page arrives. Then a key that nobody has would lead to the question
          // whether to give the calendar up: a lie that Home has to believe after a restore.
          if (this.#believes) one.key = this.#keyOf(one.collection) ?? one.key;
          page.revisions.push(one);
          if (this.clock % 2) {
            page.refused.push(refusedAt(page.revisions.pop()!));
          }
        }
      },
      lieInChanges: (page) => {
        this.attack?.changes?.(page);
        if (this.#takesFalsePosition()) addAhead(page, this.revisionAhead(1));
      },
      note: (text) => this.note(text),
    }, this.hasWake);
  }

  static async create(config: Config): Promise<World> {
    seedRandom(random(config.seed ^ 0x1b873593));
    const w = new World(config);
    const next = w.#random;
    w.home = w.#newNode('home');
    w.facade = w.#newNode('facade');
    await w.#pairNodes();
    for (let i = 0; i < 3; i++) {
      const device = await w.#addAtHome();
      w.phones.push({
        index: i,
        device,
        at: 'home',
        careful: config.plain || i < 2 || next() % 3 > 0,
        paths: new Map(),
        wait: null,
        answers: 0,
        fullLists: 0,
      });
    }
    await w.addCollection('p0');
    await w.addCollection('p1');
    if (config.plain || next() % 8 > 0) {
      await w.setLink(true);
      await w.calm();
      for (const phone of w.phones) {
        for (const path of PATHS) await w.sync(phone, path);
      }
      await w.calm();
    }
    return w;
  }

  async close(): Promise<void> {
    this.network.up = false;
    this.network.abandon();
    for (const phone of this.phones) phone.wait = null;
    await this.home.close();
    await this.facade.close();
    await idle();
    Deno.removeSync(this.root, { recursive: true });
  }

  #newNode(role: Role): SimNode {
    if (role === 'facade') this.#wasShortened = false;
    this.#present[role] = new Set();
    this.#marked[role] = new Set();
    return new SimNode({
      role,
      root: this.root,
      time: this.time,
      offset: this.#offsets[role],
      network: this.network,
      limits: { bytes: 8 * 1024 * 1024, items: this.#pageSize },
      names: this,
    });
  }

  /** What `enroll` does on both sides. */
  async #pairNodes(): Promise<void> {
    const peer = { url: 'https://facade:1', pin: 'pin', node: 'facade' };
    new StoredPairing(this.facade.store).write({
      secret: null,
      peer: { pin: 'pin', node: 'home' },
    });
    await this.home.home?.close();
    await this.home.link.pair(peer);
    this.home.startHome();
    await idle();
  }

  // Helpers

  get clock(): number {
    return this.time.now;
  }

  note(text: string): void {
    this.trace.push(text);
  }

  /** The trace with short names. */
  story(): string {
    return this.trace.join('\n').replace(
      /[a-z2-7]{26}/g,
      (id) => this.#labels.get(id) ?? id.slice(0, 4),
    );
  }

  label(id: string, text: string): void {
    this.#labels.set(id, text);
  }

  fail(code: string, detail: string): void {
    if (this.failures.some((one) => one.code === code)) return;
    this.failures.push({ code, detail });
    this.note(`!!! ${code}: ${detail}`);
  }

  count(what: string): void {
    this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
  }

  node(role: Role): SimNode {
    return role === 'home' ? this.home : this.facade;
  }

  get paired(): boolean {
    return this.home.link.isPaired();
  }

  nameOf(rev: Position): string {
    return this.truth.get(rev)!.name;
  }

  unlockOf(device: Id) {
    return this.#secrets.get(device)?.unlock ?? null;
  }

  /** What a commit has changed. Nothing else can have happened since. */
  committed(node: SimNode, before: Picture): void {
    type Row = {
      mark: Mark;
      uid: string | null;
      rev: Position;
      collection: Id;
      kind: string;
      time: number;
      place: string;
      replaces: string;
    };
    const { role } = node;
    const old = this.#present[role];
    const all = node.look((db) =>
      rows<Row>(
        db,
        `SELECT rev, collection, kind, time, place, replaces, mark,
           uid_tag AS uid
         FROM revisions ORDER BY id`,
      )
    );
    for (const one of all) {
      // Home puts a refused edit that it cannot open among the unreadable ones.
      if (this.refused.has(one.rev)) continue;
      if (!this.truth.has(one.rev)) this.#created(node, one);
      else if (!old.has(one.rev)) this.#stored(role, one.rev);
    }
    const now = new Set(all.map(({ rev }) => rev));
    checkPropsStay(this, node, before);
    if (role === 'home' || !this.#wasShortened) {
      checkNotTooEarly(this, node, before);
    }
    if (role === 'facade') {
      for (const rev of old) {
        const t = this.truth.get(rev);
        if (t === undefined || now.has(rev)) continue;
        // Neither a deleted conflict nor a removed calendar is gone because of its age.
        const { cleared, removedCollections } = node.picture;
        if (cleared.get(t.id)?.has(rev)) continue;
        if (removedCollections.has(t.id)) continue;
        t.expired ||= !this.#isFollowed(rev, now);
        // Each node has a clock of its own.
        t.cleaned = this.clock - t.written >= KEEP - 2 * DAY;
      }
    }
    this.#present[role] = now;
    this.#followCleared(node, before);
    if (role === 'home') {
      this.#followUnreadable(node);
      this.#recordsMade(node);
      this.#followRefused(node);
    } else {
      // The confirmation of a Home that was restored since then can still arrive.
      for (const one of this.refused.values()) {
        const has = node.picture.refused.has(one.rev);
        if (one.missing && !has) one.lost ??= 'restored Home';
      }
      for (const sealed of node.picture.devices.values()) {
        for (const g of this.#records.get(sealed) ?? []) g.reached = true;
      }
    }
  }

  /** Decided when Home rejects it, because the devices can change later. */
  #followUnreadable({ picture }: SimNode): void {
    for (const [rev, key] of picture.quarantined) {
      const t = this.truth.get(rev);
      if (t === undefined || t.invalid || t.unreadable) continue;
      t.unreadable = isKeyLost(this, t.id, key);
    }
  }

  /** One of these was built on it. */
  #isFollowed(rev: Position, by: ReadonlySet<Position>): boolean {
    return [...by].some((one) => this.truth.get(one)?.knew.has(rev));
  }

  #created(
    { role }: SimNode,
    { rev, collection, kind, time, replaces, mark, uid }: {
      mark: Mark;
      uid: string | null;
      rev: Position;
      collection: Id;
      kind: string;
      time: number;
      replaces: string;
    },
  ): void {
    const writing = this.#writing;
    if (writing === null) throw new Error('nobody wrote this revision');
    const knew = new Set<Position>();
    for (const one of writing.base(kind)) {
      knew.add(one);
      for (const older of this.truth.get(one)?.knew ?? []) knew.add(older);
    }
    this.truth.set(rev, {
      rev,
      node: role,
      id: collection,
      name: writing.name(kind),
      kind,
      time,
      written: this.clock,
      invalid: writing.invalid && kind !== 'deleted',
      unreadable: false,
      knew,
      names: new Set(splitMarks(replaces)),
      acked: false,
      atHome: role === 'home',
      atFacade: role === 'facade',
      met: this.paired ? null : this.clock,
      lost: null,
      missing: null,
      wasLost: false,
      cleaned: false,
      expired: false,
      mark,
      uid,
      cleared: null,
    });
    writing.created.push(rev);
    this.note(
      `    ${rev} = ${kind} ${collection}/${writing.name(kind)} replaces ` +
        `${splitMarks(replaces).length}, knew [${[...knew].join(' ')}]` +
        (writing.invalid ? ' invalid' : ''),
    );
  }

  #stored(role: Role, rev: Position): void {
    const t = this.truth.get(rev)!;
    if (role === 'facade') t.atFacade = true;
    else {
      t.atHome = true;
      t.missing = null;
    }
    t.met ??= this.clock;
    t.lost = null;
    t.cleaned = false;
  }

  #followCleared(node: SimNode, before: Picture): void {
    const { role } = node;
    const now = [...node.picture.cleared.values()].flatMap((all) => [
      ...all.keys(),
    ]);
    const fresh = now.filter((rev) => !this.#marked[role].has(rev));
    this.#marked[role] = new Set(now);
    if (role === 'home' && !this.#isTakeOver(node)) {
      for (const rev of fresh) this.#conflictCleared(node, before, rev);
    }
    // Its test knows which marks are false, and this does not.
    if (this.attack !== null) return;
    for (const rev of fresh) checkCleared(this, node, rev);
  }

  /** The last commit of Home was step 3 of a full exchange. */
  #isTakeOver(home: SimNode): boolean {
    const merged = home.look(readExchange).waiting?.merged ?? null;
    return merged !== null && merged !== this.#merged;
  }

  /** Home itself deleted this conflict. What apps see cannot have changed meanwhile, so `before` has the winner. */
  #conflictCleared(home: SimNode, before: Picture, rev: Position): void {
    const t = this.truth.get(rev)!;
    const { id, name } = t;
    const others = home.revisions(id, name, before);
    const revision = others.find((one) => one.rev === rev);
    const { candidates, shown } = home.choice(id, name, before);
    const { visible } = home.view(id, before);
    const winner = shown?.rev === rev
      ? [...visible.values()].find((one) => one.uidTag === t.uid)
      : shown;
    if (
      revision === undefined || !candidates.includes(revision) || !winner ||
      winner.rev === rev
    ) {
      return this.fail('8-never', `Home deletes ${rev}, which is no conflict`);
    }
    t.cleared ??= { revision, winners: [], others: new Set(), atFacade: false };
    for (const one of others) t.cleared.others.add(one.rev);
    if (!t.cleared.winners.includes(winner.rev)) {
      t.cleared.winners.push(winner.rev);
    }
    this.count(
      `conflict deleted${this.network.up ? '' : ', link down'}` +
        (this.paired ? '' : ', no Facade'),
    );
    if (name === PROPS) this.count('conflict of properties deleted');
    this.note(`    conflict ${rev} is deleted, ${winner.rev} beats it`);
  }

  /** For something that is shown, and a true one that also names something that is shown. */
  #falseMarks(): ClearedMark[] {
    const { picture } = this.home;
    const marks: ClearedMark[] = [];
    for (const id of picture.held.keys()) {
      const shown = [...this.home.view(id).visible.values()];
      if (shown.length === 0) continue;
      const { rev, mark, replaces } = shown[this.clock % shown.length];
      marks.push({ collection: id, rev, replaces });
      this.#forged.add(rev);
      this.count('false mark sent');
      const [known] = picture.cleared.get(id) ?? [];
      if (known === undefined) continue;
      const longer = [...known[1], mark];
      marks.push({ collection: id, rev: known[0], replaces: longer });
      this.count('true mark sent with a false list');
    }
    return marks;
  }

  get #removedAtHome(): Id[] {
    const { removedDevices, removedCollections } = this.home.picture;
    return [...removedDevices, ...removedCollections];
  }

  get #exchange(): Exchange {
    return this.home.look(readExchange);
  }

  /**
   * A false answer to `hello`: Home was rolled back. Not while Home expects a restore, because then it has to believe the
   * Facade. The last kind names the position of a restore that Home has dealt with.
   */
  #lieInHello(answer: HelloResponse): HelloResponse {
    const { expected, decided } = this.#exchange;
    if (this.#lies === 0 || expected) return answer;
    const kind = this.#lies-- % 3;
    this.count('rollback claimed falsely');
    const lie = { ...answer };
    this.#lied.add(lie);
    if (kind === 0) lie.processed = `${newId()}.7`;
    else lie.confirmed = `${newId()}.${2 ** 40}`;
    if (kind === 2 && decided !== null && !this.#isPutBack) {
      this.#isNeedless = true;
      lie.processed = decided.processed;
    }
    return lie;
  }

  /** False removals, marks and records on the first page of `all`. */
  #lieInAll(page: AllPage): void {
    page.removed.cleared.push(...this.#falseMarks());
    const { devices, paths } = this.home.picture;
    const [device] = devices.keys();
    const [collection] = paths.values();
    const stranger = newId();
    page.removed.devices.push(...device === undefined ? [] : [device]);
    page.removed.collections.push(
      ...collection === undefined ? [] : [collection],
    );
    for (const id of [...page.removed.devices, ...page.removed.collections]) {
      if (id === device || id === collection) this.#slandered.add(id);
    }
    this.#slandered.add(stranger);
    // Newer than any of Home, and with nothing in it.
    const nonsense = { version: 1e9, verifier: 'AAAA', keyring: 'AAAA' };
    page.devices = [
      ...page.devices.map((one) => ({ ...one, ...nonsense })),
      { device: stranger, ...nonsense },
    ];
    this.count('false removals sent');
  }

  #takesFalsePosition(): boolean {
    if (this.#falsePositions === 0) return false;
    this.#falsePositions--;
    this.count('false position sent');
    return true;
  }

  /** A version, as somebody without any key can make it, at a position that Home uses soon. */
  revisionAhead(by: number): Revision {
    const { store, picture } = this.home;
    const [collection] = picture.paths.values();
    const { seq } = this.home.look(readNode);
    const rev = `${store.run}.${seq + by}`;
    this.#claimed.add(rev);
    return {
      collection: collection ?? newId(),
      object: newId(),
      rev,
      key: newId(),
      replaces: [],
      kind: 'item',
      time: this.clock,
      uidTag: null,
      sealed: 'AAAA',
    };
  }

  /** The newest one. Whoever controls the Facade reads its ID in every version. */
  #keyOf(id: Id): Id | undefined {
    return this.home.picture.roots.get(id)?.at(-1);
  }

  tookPage(positions: readonly Position[], isRefused: boolean): void {
    if (this.attack !== null) return;
    if (isRefused) this.count('page with a false position refused');
    const wrong = positions.filter((at) => this.#claimed.has(at));
    if (isRefused && wrong.length === 0) {
      this.fail('9-refuses', 'Home refuses an honest page');
    }
    // Home only goes on, so it had not reached it before either.
    const { run } = this.home.store;
    const isStillAhead = (at: Position) =>
      this.home.look((db) => isAhead(db, run, at));
    if (!isRefused && wrong.some(isStillAhead)) {
      this.fail('9-ahead', 'Home takes a position that it will use itself');
    }
    const { quarantined } = this.home.picture;
    if (wrong.some((at) => quarantined.has(at))) {
      this.fail('9-position', 'Home has something at a position of its own');
    }
  }

  asked(theirs: State): void {
    this.#wasLiedTo = this.#lied.has(theirs) || this.attack !== null;
    this.note('    Home asks whether it was restored');
    if (this.#wasLiedTo) this.count('question after a lie');
    else if (this.#isPutBack) {
      this.count('question after files were put back');
    } else if (this.#isNeedless) {
      this.count('question after a needless exchange');
    } else this.fail('9-asks', 'Home asks without a reason');
  }

  /** The admin answers, if there is a question. They know whether it is true. "No" leads to unpairing. */
  async answer(isSure: boolean): Promise<void> {
    if (!this.paired || !this.#exchange.asked) return;
    if (this.#wasLiedTo || !isSure) {
      this.count('admin says no');
      return await this.unpair();
    }
    this.count('admin says yes');
    this.note('admin: Home was restored');
    this.network.abandon();
    await confirmRestore(this.home.store, {
      retry: () => this.checkNow(),
    });
    await this.after();
  }

  /**
   * When a full exchange that nothing asked for stops after `merged`, the next session goes on without `resume`. Home
   * takes the `merged` that arrives with the log for it, and itself for rolled back. It never begins one itself.
   */
  greeted({ rollback, restored, full }: Greeting, told: boolean): void {
    this.#believes = restored;
    this.#removedBefore = new Set(this.#removedAtHome);
    // Whatever was put back had everything that the Facade knows.
    if (!told) this.#isPutBack = false;
    if (this.#exchange.asked) this.fail('9-stays', 'the question stays');
    // It is known until `merged`, and no longer than the first `hello` in order.
    if (
      restored !== this.#exchange.expected || rollback !== null && !restored
    ) {
      this.fail('9-believes', 'Home goes on without knowing of a restore');
    }
    if (restored && !told) {
      if (this.#isNeedless) this.count('needless exchange seen as a rollback');
      else this.fail('0-rollback', 'Home was not rolled back');
    }
    if (!full && this.#exchange.waiting === null) this.#isNeedless = false;
  }

  tookOver(
    said: AllPage['removed'] & { records: Id[] },
    wrong: FalseRemovals,
    restored: boolean,
  ): void {
    if (this.attack !== null) return; // Its test knows what is false, and this does not.
    if (restored) this.#isPutBack = false;
    if (this.#exchange.expected) this.fail('9-stays', 'the restore is over');
    for (const id of [...wrong.devices, ...wrong.collections]) {
      this.count('false removal ignored and reported');
      if (this.#slandered.has(id)) continue;
      this.fail('9-ignored', `Home ignores ${id}, which is true`);
    }
    const { cleared, removedCollections, devices } = this.home.picture;
    const strangers = said.records.filter((id) => !devices.has(id));
    const all = [...said.devices, ...said.collections, ...strangers];
    for (const id of restored ? [] : all) {
      if (this.#removedAtHome.includes(id)) continue;
      if ([...wrong.devices, ...wrong.collections].includes(id)) continue;
      this.fail('9-silent', `nobody hears of the false removal of ${id}`);
    }
    for (const id of restored ? [] : this.#removedAtHome) {
      if (this.#removedBefore.has(id)) continue;
      if (this.removedDevices.has(id) || this.given.has(id)) continue;
      this.fail('9-removed', `Home has removed ${id}, which is false`);
    }
    const told = new Set(wrong.cleared.map(({ rev }) => rev));
    for (const rev of told) {
      this.count('false mark ignored and reported');
      if (this.#forged.has(rev)) continue;
      this.fail('8-ignored', `Home ignores the mark of ${rev}, which is true`);
    }
    for (const { rev, collection } of said.cleared) {
      const isKnown = cleared.get(collection)?.has(rev) ?? false;
      if (restored && !isKnown && !removedCollections.has(collection)) {
        this.fail('8-not-taken', `Home lacks ${rev} after a rollback`);
      }
      if (restored || isKnown || told.has(rev)) continue;
      if (removedCollections.has(collection)) continue;
      this.fail('8-silent', `nobody hears of the false mark of ${rev}`);
    }
  }

  /** Follows which decisions of the admin the present records of Home stand for. */
  #recordsMade(home: SimNode): void {
    const { devices } = home.picture;
    const { waiting, decided } = home.look(readExchange);
    const merged = waiting?.merged ?? null;
    const afterRollback = merged !== null && merged !== this.#merged &&
      this.#mergedAfterRollback(home);
    this.#merged = merged;
    for (const [device, sealed] of devices) {
      const old = this.#devices.get(device);
      const theirs = this.facade.picture.devices.get(device);
      const bases = [old, ...afterRollback ? [theirs] : []]
        .flatMap((one) =>
          one === undefined ? [] : this.#records.get(one) ?? []
        );
      if (sealed === old && !afterRollback) continue;
      this.#records.set(sealed, this.grants.filter((g) => bases.includes(g)));
    }
    this.#devices = new Map(devices);
    if (decided !== null && afterRollback) this.#readDifferences(home);
  }

  /** Only then are the records of the Facade a basis for new ones (10.1). */
  #mergedAfterRollback(home: SimNode): boolean {
    const text = JSON.stringify(home.look(readExchange).decided);
    const news = text !== this.#decided;
    this.#decided = text;
    return news;
  }

  #readDifferences(home: SimNode): void {
    type Row = {
      device: Id;
      collection: Id;
      result: string | null;
      time: number;
    };
    const found = home.look((db) =>
      rows<Row>(db, 'SELECT * FROM access_differences')
    );
    for (const { device, collection, result, time } of found) {
      // Only what this exchange has listed: the time is the one of its transaction.
      if (result !== null || time !== home.clock()) continue;
      this.note(`    listed: ${device} has no access to ${collection}`);
      for (const g of this.grants) {
        if (g.device === device && g.id === collection && g.gives) {
          g.listed = true;
        }
      }
    }
  }

  /** The record that Home has for this device includes this change. */
  includedAtHome(g: Grant): boolean {
    const sealed = this.home.picture.devices.get(g.device);
    return sealed !== undefined &&
      (this.#records.get(sealed)?.includes(g) ?? false);
  }

  // Phones

  phonePath(phone: Phone, path: string): PhonePath {
    let p = phone.paths.get(path);
    if (p === undefined) {
      p = { token: null, id: null, items: new Map(), seen: new Map() };
      phone.paths.set(path, p);
    }
    return p;
  }

  #see(
    p: PhonePath,
    name: string,
    rev: Position,
    how: 'listing' | 'write',
  ): void {
    const map = p.seen.get(name) ?? new Map();
    p.seen.set(name, map);
    if (map.get(rev) !== 'listing') map.set(rev, how);
  }

  #reachable(phone: Phone): boolean {
    return phone.at === 'home' || this.paired;
  }

  /** A local edit; it is sent at the next sync. */
  edit(phone: Phone, path: string, name: string, uid?: string): void {
    if (phone.wait) return;
    const p = this.phonePath(phone, path);
    const copy = p.items.get(name);
    if (copy?.dirty === 'deleted') return;
    if (copy) {
      if (copy.dirty === 'no') copy.dirty = 'edit';
    } else {
      p.items.set(name, {
        etag: null,
        uid: uid ?? `u${++this.#serial}`,
        dirty: 'new',
      });
    }
    this.note(`phone${phone.index} edits ${path}/${name}`);
  }

  erase(phone: Phone, path: string, name: string): void {
    if (phone.wait) return;
    const p = this.phonePath(phone, path);
    const copy = p.items.get(name);
    if (!copy) return;
    if (copy.dirty === 'new') p.items.delete(name);
    else copy.dirty = 'deleted';
    this.note(`phone${phone.index} deletes ${path}/${name}`);
  }

  /** Runs the requests of one phone until they are answered or wait for the link. */
  async #ask(
    phone: Phone,
    work: (node: SimNode, present: () => boolean) => Promise<void>,
  ): Promise<void> {
    if (phone.wait || !this.#reachable(phone)) return;
    const node = this.node(phone.at);
    const { store } = node;
    const token = phone.wait = {};
    const present = () => phone.wait === token && node.store === store;
    const task = async () => {
      try {
        await work(node, present);
      } catch (error) {
        if (error instanceof Struck || node.struck || !present()) return;
        if (error instanceof AccessLostError) return;
        if (error instanceof OpenError) {
          this.fail('6-key', `${phone.device} cannot open an item`);
        } else this.fail('0-error', String((error as Error).stack ?? error));
      } finally {
        if (phone.wait === token) phone.wait = null;
      }
    };
    void task();
    await idle();
  }

  async #login(node: SimNode, phone: Phone): Promise<Session | null> {
    const { password } = this.#secrets.get(phone.device)!;
    try {
      const session = await node.vault.unlock(USER, password);
      if (session !== null) this.used.add(phone.device);
      return session;
    } catch (error) {
      if (error instanceof NotFilledError) return null;
      throw error;
    }
  }

  /** Runs a write, and knows what its revisions are based on. */
  async #write<T>(
    node: SimNode,
    writing: () => Pick<Writing, 'name' | 'base'> & { invalid?: boolean },
    work: () => Promise<T>,
  ): Promise<{ result: T; created: Position[] }> {
    const created: Position[] = [];
    node.atNextWrite = () => {
      this.#writing = { invalid: false, ...writing(), created };
    };
    const running = work();
    // A write that was refused before its turn has none.
    if (node.atNextWrite !== null) {
      const hook = node.atNextWrite;
      const result = await running;
      if (node.atNextWrite === hook) node.atNextWrite = null;
      return { result, created };
    }
    return { result: await running, created };
  }

  /** Row 1 of 7.1: what the node holds of this object and of those it hides (7.3). */
  #baseOf(node: SimNode, id: Id, name: string): Position[] {
    const { visible, hidden } = node.view(id);
    const uid = visible.get(name)?.uidTag ?? null;
    const names = [
      name,
      ...hidden.filter(({ uidTag }) => uid !== null && uidTag === uid)
        .map((one) => one.name),
    ];
    return names.flatMap((one) => node.revisions(id, one))
      .map(({ rev }) => rev);
  }

  /** Like DAVx5: local changes first, then the listing. */
  async sync(
    phone: Phone,
    path: string,
    how: {
      uploads?: number;
      read?: boolean;
      loseReply?: boolean;
      invalid?: boolean;
    } = {},
  ): Promise<void> {
    await this.#ask(phone, async (node, present) => {
      const p = this.phonePath(phone, path);
      const session = await this.#login(node, phone);
      if (session === null || !present()) return;
      const found = await session.collection(path);
      if (!present()) return;
      if (typeof found !== 'string' && 'kind' in found) {
        this.note(`phone${phone.index} ${path} at ${phone.at}: 503`);
        return;
      }
      let left = how.uploads ?? Infinity;
      for (const [name, copy] of [...p.items]) {
        if (copy.dirty === 'no') continue;
        if (left-- <= 0) return;
        const on = await this.#upload(node, phone, path, found, name, how);
        if (!on || !present()) return;
      }
      if (how.read === false) return;
      if (found === 'not-found') this.#pathGone(phone, path);
      else await this.#read(node, phone, path, found, present);
    });
  }

  /** Returns whether the phone goes on. */
  async #upload(
    node: SimNode,
    phone: Phone,
    path: string,
    found: Collection | 'not-found',
    name: string,
    how: { loseReply?: boolean; invalid?: boolean },
  ): Promise<boolean> {
    const p = this.phonePath(phone, path);
    const copy = p.items.get(name)!;
    const gone = copy.dirty === 'deleted';
    let result: Result = { kind: 'not-found' };
    let created: Position[] = [];
    const id = node.accessOf(phone.device).get(path);
    if (found !== 'not-found' && id !== undefined) {
      const { etag } = copy;
      const when = !phone.careful
        ? {}
        : etag !== null
        ? { match: [etag] }
        : { noneMatch: '*' as const };
      const writing = () => {
        const shown = node.view(id).visible.get(name)?.rev;
        const onShown = when.match === undefined || shown === revOf(etag!);
        const base = onShown ? this.#baseOf(node, id, name) : [revOf(etag!)];
        const invalid = how.invalid === true && phone.at === 'facade';
        return { name: () => name, base: () => base, invalid };
      };
      ({ result, created } = await this.#write(
        node,
        writing,
        () =>
          gone
            ? found.remove(name, when)
            : found.put(name, event(copy.uid, String(++this.#serial)), when),
      ));
    }
    this.note(
      `phone${phone.index} ${gone ? 'DELETE' : 'PUT'} ${path}/${name} at ` +
        `${phone.at} if ${copy.etag && revOf(copy.etag)} -> ${result.kind}`,
    );
    // What the DAV layer does before it answers 412.
    if (!gone && result.kind === 'precondition-failed') {
      const item = event(copy.uid, String(++this.#serial));
      await this.#keep(node, id!, found as Collection, name, item, how);
    }
    if (how.loseReply) {
      this.note('    the reply is lost');
      return false;
    }
    if (result.kind === 'ok') {
      const [rev] = created;
      this.truth.get(rev)!.acked = true;
      this.#see(p, name, rev, 'write');
      this.#checkShown(node, phone, id!, name, gone, rev);
      if (gone) p.items.delete(name);
      else {
        if (revOf(result.etag!) !== rev) {
          this.fail('0-etag', `${result.etag} is not that of ${rev}`);
        }
        copy.etag = result.etag;
        copy.dirty = 'no';
      }
      return true;
    }
    // The local change is dropped; the listing brings what is newer.
    if (!gone && result.kind !== 'precondition-failed') {
      this.count(`edit refused with ${result.kind}`);
    }
    if (copy.dirty === 'new') p.items.delete(name);
    else copy.dirty = 'no';
    return true;
  }

  /** The edit is lost for the app, but not for the people. */
  async #keep(
    node: SimNode,
    id: Id,
    found: Collection,
    name: string,
    item: NewItem,
    { invalid = false }: { invalid?: boolean },
  ): Promise<void> {
    const before = node.picture.refused;
    const { kind } = await found.keepRefused(name, item);
    if (kind !== 'kept' || node.struck) return;
    for (const rev of node.picture.refused.keys()) {
      if (before.has(rev) || this.refused.has(rev)) continue;
      const bad = invalid && node.role === 'facade';
      const learned = node.role === 'home'
        ? node.picture.refused.get(rev)!.learned
        : null;
      const one = {
        rev,
        id,
        invalid: bad,
        missing: false,
        learned,
        lost: null,
      };
      this.refused.set(rev, one);
      this.note(`    ${rev} = refused ${id}/${name}${bad ? ' invalid' : ''}`);
    }
  }

  /** Home deletes one 180 days after it learned of it (addendum 4), and not before. */
  #followRefused(home: SimNode): void {
    const { refused, quarantined } = home.picture;
    for (const one of this.refused.values()) {
      const learned = refused.get(one.rev)?.learned ?? null;
      if (learned !== null || quarantined.has(one.rev)) {
        one.missing = false;
        one.lost = null;
      } else if (one.learned !== null && home.clock() - one.learned >= KEEP) {
        one.lost ??= 'deleted because of its age';
      }
      one.learned = learned;
    }
  }

  /** Home was put back, or the Facade is gone. */
  #loseRefused(why: string, facadeIsGone: boolean): void {
    const { refused, quarantined } = this.home.picture;
    const { refused: there } = this.facade.picture;
    for (const one of this.refused.values()) {
      const here = refused.has(one.rev) || quarantined.has(one.rev);
      if (!here && one.learned !== null) one.missing = true;
      one.learned = refused.get(one.rev)?.learned ?? null;
      if (here || (!facadeIsGone && there.has(one.rev))) continue;
      one.lost ??= why;
    }
  }

  /** Check 6: an accepted write is visible at that node at once. */
  #checkShown(
    node: SimNode,
    phone: Phone,
    id: Id,
    name: string,
    gone: boolean,
    rev: Position,
  ): void {
    const view = node.view(id);
    const shown = view.visible.get(name)?.rev;
    if (gone ? shown === undefined : shown === rev) return;
    // Hidden by 7.3: the version that wins this name by 7.2, maybe this edit.
    const hidden = gone
      ? undefined
      : view.hidden.find((one) => one.name === name);
    const over = [...view.visible.values()]
      .find(({ uidTag }) => uidTag === hidden?.uidTag)?.rev;
    const winner = shown ?? (hidden?.rev === rev ? over : hidden?.rev);
    const { knew } = this.truth.get(rev)!;
    if (winner && !knew.has(winner) && !(over && knew.has(over))) {
      this.count('accepted edit that loses at once (check 6)');
      return;
    }
    this.fail('6', `${rev} accepted, but ${shown} is shown at ${phone.at}`);
  }

  /** The changes since the token, or everything. */
  async #read(
    node: SimNode,
    phone: Phone,
    path: string,
    found: Collection,
    present: () => boolean,
  ): Promise<void> {
    const p = this.phonePath(phone, path);
    const before = new Map([...p.items].map(([name, copy]) => [name, copy]));
    let token = phone.careful ? p.token : null;
    if (token !== null) {
      const changes = await found.changes(token);
      if (!present()) return;
      if (changes.kind === 'behind') {
        this.note(`phone${phone.index} ${path} at ${phone.at}: 503`);
        return;
      }
      if (changes.kind === 'ok') {
        for (const name of changes.removed) p.items.delete(name);
        for (const { name, etag } of changes.changed) {
          p.items.set(name, { etag, uid: '', dirty: 'no' });
        }
        p.token = changes.token;
      } else token = null;
    }
    if (token === null) {
      const list = await found.list();
      if (!present()) return;
      if (list.kind === 'behind') {
        this.note(`phone${phone.index} ${path} at ${phone.at}: 503`);
        return;
      }
      p.items.clear();
      for (const { name, etag } of list.items) {
        p.items.set(name, { etag, uid: '', dirty: 'no' });
      }
      phone.fullLists++;
      p.token = phone.careful ? list.token : null;
    }
    // The app reads what is new to it, and must be able to open it.
    const missing = [...p.items].filter(([, { uid }]) => uid === '')
      .map(([name]) => name);
    const items = await found.get(missing);
    if (!present()) return;
    missing.forEach((name, i) => {
      p.items.get(name)!.uid = items[i]?.uid ?? '';
    });
    phone.answers++;
    const id = node.accessOf(phone.device).get(path);
    if (id === undefined) return;
    p.id = id;
    this.note(
      `phone${phone.index} lists ${path} at ${phone.at} ` +
        (token ? 'since token' : 'in full') + ': ' +
        [...p.items].map(([name, { etag }]) => `${name}=${revOf(etag!)}`)
          .join(' '),
    );
    if (phone.careful) judgeListing(this, phone, p, node, { id, before });
    // Changes say nothing about an own write that this node has not got yet.
    for (const [name, { rev }] of node.view(id).visible) {
      this.#see(p, name, rev, 'listing');
    }
    for (const [name, map] of p.seen) {
      const { shown } = node.choice(id, name);
      if (shown?.kind === 'deleted') map.set(shown.rev, 'listing');
      // An own write stays one until a listing could contain it.
      for (const rev of map.keys()) {
        if (this.#knownThere(node, id, rev)) map.set(rev, 'listing');
      }
    }
  }

  #pathGone(phone: Phone, path: string): void {
    const old = phone.paths.get(path);
    phone.paths.delete(path);
    phone.answers++;
    if (!old?.id || !phone.careful) return;
    this.note(`phone${phone.index} ${path} at ${phone.at}: 404`);
    const { id } = old;
    const access = this.home.accessOf(phone.device).get(path);
    const taken = this.grants.some((g) =>
      g.device === phone.device && g.id === id && !g.gives
    );
    if (taken) return; // 404 was true for a while
    if (this.#propsAreLost(id)) {
      this.count('phone had seen: a calendar whose `props` are lost');
      return; // without `props` it does not exist (6)
    }
    const removed = this.node(phone.at).picture.removedCollections.has(id);
    if (phone.at === 'facade' && access === id && !removed) {
      this.fail(
        '4-collection',
        `phone${phone.index} saw ${path}, the Facade answers 404`,
      );
    }
  }

  /** This node had it, or something valid that was built on it. */
  #knownThere(node: SimNode, id: Id, rev: Position): boolean {
    if (node.contains(rev) || node.peerProcessed(rev)) return true;
    const held = [...node.picture.held.get(id)?.values() ?? []].flat();
    return held.some((one) => {
      const t = this.truth.get(one.rev)!;
      return one.rev === rev || !t.invalid && t.knew.has(rev);
    });
  }

  /** Every `props` revision of this collection is lost with a node. */
  #propsAreLost(id: Id): boolean {
    const all = [...this.truth.values()].filter((t) =>
      t.id === id && t.kind === 'props'
    );
    return all.length > 0 && all.every((t) => t.lost !== null || t.invalid);
  }

  #dropWaits(role: Role): void {
    for (const phone of this.phones) if (phone.at === role) phone.wait = null;
  }

  async move(
    phone: Phone,
    from: string,
    name: string,
    to: string,
    newName: string,
  ): Promise<void> {
    await this.#ask(phone, async (node, present) => {
      const source = this.phonePath(phone, from);
      const copy = source.items.get(name);
      const target = this.phonePath(phone, to);
      if (!copy?.etag || copy.dirty !== 'no' || target.items.has(newName)) {
        return;
      }
      const session = await this.#login(node, phone);
      if (session === null || !present()) return;
      const access = node.accessOf(phone.device);
      const [fromId, toId] = [access.get(from), access.get(to)];
      const { result, created } = await this.#write(
        node,
        () => {
          const old = this.#baseOf(node, fromId!, name);
          const there = this.#baseOf(node, toId!, newName);
          const base = fromId === toId ? [...there, ...old] : there;
          return {
            name: (kind) => kind === 'deleted' ? name : newName,
            base: (kind) => kind === 'deleted' ? old : base,
          };
        },
        () =>
          session.move(
            { path: from, name },
            { path: to, name: newName },
            { match: [copy.etag!] },
            false,
          ),
      );
      this.note(
        `phone${phone.index} MOVE ${from}/${name} to ${to}/${newName} at ` +
          `${phone.at} -> ${result.kind}`,
      );
      if (result.kind !== 'ok') return;
      for (const rev of created) {
        const t = this.truth.get(rev)!;
        t.acked = true;
        if (t.kind === 'deleted') this.#see(source, name, rev, 'write');
        else this.#see(target, newName, rev, 'write');
      }
      source.items.delete(name);
      target.items.set(newName, { ...copy, etag: result.etag });
    });
  }

  async setProps(phone: Phone, path: string, invalid = false): Promise<void> {
    await this.#ask(phone, async (node, present) => {
      const session = await this.#login(node, phone);
      if (session === null || !present()) return;
      const found = await session.collection(path);
      if (!present() || typeof found === 'string' || 'kind' in found) return;
      const id = node.accessOf(phone.device).get(path)!;
      const { result, created } = await this.#write(
        node,
        () => {
          const base = this.#baseOf(node, id, PROPS);
          return {
            name: () => PROPS,
            base: () => base,
            invalid: invalid && phone.at === 'facade',
          };
        },
        () => found.setProps({ color: `#${++this.#serial}` }),
      );
      this.note(
        `phone${phone.index} props ${path} at ${phone.at} -> ${result.kind}`,
      );
      if (result.kind !== 'ok') return;
      for (const rev of created) this.truth.get(rev)!.acked = true;
    });
  }

  // Network

  async setLink(up: boolean): Promise<void> {
    if (this.network.up === up) return;
    this.network.up = up;
    if (!up) this.network.abandon();
    this.note(`link ${up ? 'up' : 'down'}`);
    // Home does not notice by itself that the line is good again: somebody presses "Check now".
    if (up) await this.visit();
    else await this.after();
  }

  /** After a failure Home does not wait: what the pauses do has its own tests. Between two visits it does. */
  #reconnect(): void {
    const { home } = this.home;
    if (!this.network.up || home === null) return;
    const { cause, checking, stopped } = home.status;
    if (cause !== null && !checking && !stopped) this.checkNow();
  }

  /** Home begins a visit, as soon as it may after the one before. */
  async visit(): Promise<void> {
    this.time.advance(DISTANCE_MS);
    await idle();
    // What asks during a visit gets another one after it.
    if (this.home.home?.status.checking === false) {
      this.checkNow();
      await idle();
      // The wake signal can have opened just now, and then a visit waits for a moment.
      if (!this.home.home.status.checking) this.time.advance(DISTANCE_MS);
    }
    await this.after();
  }

  /** Home checks in, also when nothing asks for it. */
  checkNow(): void {
    void this.home.home?.checkNow();
  }

  async deliver(index = 0): Promise<void> {
    if (!this.network.up) return;
    const envelope = this.network.take(index);
    if (envelope === undefined) return;
    this.note(`deliver ${describe(envelope)}`);
    this.network.deliver(envelope);
    await this.after();
  }

  /** What follows every step at once. */
  async after(): Promise<void> {
    await idle();
    this.#reconnect();
    await idle();
    await this.home.readKeyrings();
    await this.facade.readKeyrings();
    checkRemovedDevices(this);
    checkKeyrings(this);
    for (const { reports } of [this.home]) {
      for (const error of reports) {
        this.fail('0-link', String((error as Error).stack ?? error));
      }
    }
  }

  async abandon(): Promise<void> {
    this.network.abandon();
    await this.after();
  }

  /** In which part of the exchange Home is. */
  get phase(): string {
    const { home } = this.home;
    if (home?.status.stopped) return 'stopped';
    const main = this.network.waiting()
      .find((name) => name !== 'changes' && name !== 'push');
    return main ?? (home?.status.up ? 'normal' : 'off');
  }

  isQuiet(): boolean {
    const { up, checking, inSync } = this.home.home!.status;
    return up && !checking && inSync && this.network.isQuiet();
  }

  /** Delivers in order until nothing is left. */
  async calm(limit = 3000): Promise<boolean> {
    if (!this.paired || !this.network.up) return true;
    await this.after();
    // What is new at the Facade comes with the next visit, and nothing at Home knows of it.
    if (this.phase !== 'stopped') await this.visit();
    for (let i = 0; i < limit; i++) {
      await this.after();
      if (this.phase === 'stopped') {
        if (!await this.agree()) return false;
      } else if (this.isQuiet()) return true;
      else if (this.#exchange.asked && !this.#wasLiedTo) {
        await this.answer(true);
      } else if (this.network.isStuck()) await this.abandon();
      else if (this.network.isQuiet()) await this.visit();
      else await this.deliver();
    }
    return false;
  }

  /** 10.1: the admin accepts that Home cannot open a collection. */
  async agree(): Promise<boolean> {
    const link = this.home.home!;
    const { problem, unrecoverable } = link.status;
    if (problem !== 'unrecoverable') {
      this.fail('5-stopped', `the link has stopped: ${problem}`);
      return false;
    }
    for (const id of unrecoverable) {
      const roots = this.home.picture.roots.get(id) ?? [];
      const inRecords = [...this.facade.picture.devices.keys()]
        .filter((device) => this.home.picture.devices.has(device))
        .flatMap((device) => this.facade.keyringOf(device)!.collections)
        .filter((entry) => entry.id === id)
        .flatMap(({ seals }) => seals.map(({ key }) => key));
      const keys = [...this.facade.picture.held.get(id)?.values() ?? []]
        .flat().map(({ key }) => key);
      const opensAll = keys.every((key) =>
        roots.includes(key) || inRecords.includes(key)
      );
      this.given.set(id, opensAll ? 'root was recoverable' : 'root is lost');
      this.note(`admin gives up ${id}`);
    }
    await this.home.link.giveUp(unrecoverable);
    this.checkNow();
    await this.after();
    return true;
  }

  // Lifecycle

  async crash(role: Role): Promise<void> {
    this.#dropWaits(role);
    this.network.abandon();
    await this.node(role).restart();
    this.note(`${role} crashes, new run ${this.node(role).store.run}`);
    this.label(this.node(role).store.run, this.#runLabel(role));
    await this.after();
  }

  #runLabel(role: Role): string {
    return `${role === 'home' ? 'H' : 'F'}${++this.#serial}`;
  }

  backup(): void {
    if (this.#backups.length > 2) this.#backups.shift();
    this.#backups.push({
      files: this.home.backup(),
      clock: this.clock,
      pairing: this.#pairing,
      known: new Set(this.known.home),
      had: new Set(
        [...this.truth.values()].filter((t) => t.atHome).map((t) => t.rev),
      ),
    });
    this.note(`backup ${this.#backups.length - 1} of Home`);
  }

  /** `isMarked`: by `altay restore`, or by hand. */
  async restore(index = 0, isMarked = true): Promise<void> {
    if (this.#backups.length === 0 || !this.paired) return;
    const b = this.#backups[index % this.#backups.length];
    // 10.2: a backup from before this Facade was paired has no link keys.
    const otherPairing = b.pairing !== this.#pairing;
    if (otherPairing) this.#loseFacade();
    this.#dropWaits('home');
    this.network.abandon();
    await this.home.restart(b.files, isMarked);
    this.#isPutBack = !isMarked;
    this.#present.home = new Set(
      this.home.look((db) =>
        rows<{ rev: Position }>(db, 'SELECT rev FROM revisions')
      )
        .map(({ rev }) => rev),
    );
    this.#marked.home = new Set(
      [...this.home.picture.cleared.values()].flatMap((all) => [
        ...all.keys(),
      ]),
    );
    this.#devices = new Map(this.home.picture.devices);
    this.#merged = this.home.look(readExchange).waiting?.merged ?? null;
    this.#decided = JSON.stringify(this.home.look(readExchange).decided);
    for (const t of this.truth.values()) {
      t.atHome = b.had.has(t.rev);
      if (!t.atHome) {
        t.missing ??= b.clock;
        t.wasLost = true;
      }
      if (t.atHome) t.lost = null;
      // Not when it had only been there once, and had expired by then.
      if (this.#present.home.has(t.rev)) t.missing = null;
      if (!t.atHome && !t.atFacade) t.lost ??= 'restored Home';
    }
    this.#loseRefused('restored Home', otherPairing);
    this.known.home.clear();
    for (const device of b.known) this.known.home.add(device);
    for (const device of this.removedDevices) {
      if (this.known.home.has(device) || this.known.facade.has(device)) {
        continue;
      }
      this.removedDevices.delete(device);
      this.count('removal of a device lost with a restored Home');
    }
    this.label(this.home.store.run, this.#runLabel('home'));
    this.note(`Home restored, new run ${this.home.store.run}`);
    if (otherPairing) await this.#newFacade();
    await this.after();
  }

  #loseFacade(): void {
    this.#loseRefused('lost Facade', true);
    for (const t of this.truth.values()) {
      if (!t.atHome) t.lost ??= 'lost Facade';
      if (t.cleared !== null) t.cleared.atFacade = false;
      t.atFacade = false;
    }
    for (const device of this.removedDevices) {
      if (this.known.home.has(device)) continue;
      this.removedDevices.delete(device);
      this.count('removal of a device lost with a restored Home');
    }
    for (const g of this.grants) g.reached = false;
    this.#dropWaits('facade');
    this.known.facade.clear();
    this.had.clear();
  }

  async replaceFacade(): Promise<void> {
    if (this.paired) this.#loseFacade();
    await this.#newFacade();
    await this.after();
  }

  async #newFacade(): Promise<void> {
    this.#pairing++;
    // The days begin again: this Facade has confirmed nothing yet.
    for (const t of this.truth.values()) if (!t.cleared) t.met = null;
    this.known.facade.clear();
    this.had.clear();
    this.network.abandon();
    await this.facade.close();
    this.facade = this.#newNode('facade');
    await this.home.home?.close();
    // A new Facade has a new link key: nothing old can reach it.
    this.network.queue = [];
    await this.#pairNodes();
    this.label(this.facade.store.run, this.#runLabel('facade'));
    this.note(`new Facade paired, run ${this.facade.store.run}`);
  }

  async unpair(): Promise<void> {
    if (!this.paired) return;
    this.#loseFacade();
    this.#pairing++;
    this.network.abandon();
    await this.home.home?.close();
    this.home.home = null;
    this.network.queue = [];
    await this.home.link.unpair(); // everything counts as shared then
    for (const t of this.truth.values()) if (t.atHome) t.met ??= this.clock;
    this.note('Facade unpaired and gone');
    await this.after();
  }

  // Admin

  #grant(device: Id, id: Id, gives: boolean, at: Position): void {
    const grant = { device, id, gives, at, reached: false, listed: false };
    this.grants.push(grant);
    const sealed = this.home.picture.devices.get(device)!;
    this.#records.set(sealed, [...this.#records.get(sealed) ?? [], grant]);
  }

  async #addAtHome(): Promise<Id> {
    const ids = [...this.home.picture.paths.values()];
    const entries = this.home.look((db) =>
      ids.map((id) => admin.entryOf(db, id))
    );
    const secret = await newPhone(entries);
    const { device } = secret.record;
    this.#secrets.set(device, secret);
    this.label(device, `d${this.#secrets.size}`);
    const logged = await admin.addDevice(this.home, secret);
    for (const id of ids) this.#grant(device, id, true, logged.get(device)!);
    await this.home.readKeyrings();
    return device;
  }

  async addDevice(phone: Phone): Promise<void> {
    if (this.home.picture.devices.has(phone.device)) return;
    phone.paths.clear();
    phone.wait = null;
    phone.device = await this.#addAtHome();
    this.note(`admin adds ${phone.device} for phone${phone.index}`);
    await this.after();
  }

  async removeDevice(phone: Phone): Promise<void> {
    if (!this.home.picture.devices.has(phone.device)) return;
    await admin.removeDevice(this.home.store, phone.device);
    this.removedDevices.add(phone.device);
    this.note(`admin removes ${phone.device}`);
    await this.after();
  }

  async switchAccess(phone: Phone, path: string): Promise<void> {
    const keyring = this.home.keyringOf(phone.device);
    const id = this.home.picture.paths.get(path);
    if (keyring === null || id === undefined) return;
    const rest = keyring.collections.filter((entry) => entry.id !== id);
    const gives = rest.length === keyring.collections.length;
    const entries = gives
      ? [...rest, this.home.look((db) => admin.entryOf(db, id))]
      : rest;
    const { store } = this.home;
    const logged = await admin.setCollections(store, keyring.account, entries);
    this.#grant(phone.device, id, gives, logged.get(phone.device)!);
    this.note(`admin ${gives ? 'gives' : 'takes'} ${phone.device} ${path}`);
    await this.after();
  }

  /** Unique by itself (6). The first calendar of a name keeps the plain name. */
  #newPath(wanted: string): string {
    const again = this.#usedPaths.has(wanted);
    this.#usedPaths.add(wanted);
    return again ? `${wanted}-${++this.#serial}` : wanted;
  }

  async addCollection(wanted: string): Promise<void> {
    if (this.home.picture.paths.has(wanted)) return;
    const path = this.#newPath(wanted);
    const { id, logged } = await admin.addCollection(
      this.home.store,
      path,
      (id) => {
        this.label(id, `c-${path}`);
        this.#writing = {
          name: () => PROPS,
          base: () => [],
          invalid: false,
          created: [],
        };
      },
    );
    for (const rev of this.#writing!.created) this.truth.get(rev)!.acked = true;
    for (const [device, at] of logged) this.#grant(device, id, true, at);
    this.note(`admin creates ${path} as ${id}`);
    await this.after();
  }

  async removeCollection(path: string): Promise<void> {
    const { paths, devices } = this.home.picture;
    const id = paths.get(path);
    if (id === undefined || paths.size < 2) return;
    this.given.set(id, 'removed by the admin');
    const had = [...devices.keys()]
      .filter((one) => [...this.home.accessOf(one).values()].includes(id));
    const logged = await admin.removeCollection(this.home.store, id);
    // Part of the removal may reach the Facade before Home is restored.
    for (const device of had) {
      this.#grant(device, id, false, logged.get(device)!);
    }
    this.note(`admin removes ${path} (${id})`);
    await this.after();
  }

  async replaceKey(path: string): Promise<void> {
    const id = this.home.picture.paths.get(path);
    if (id === undefined) return;
    await admin.replaceKey(this.home.store, id);
    this.note(`admin replaces the key of ${path}`);
    await this.after();
  }

  /** The Restore button: any version Home still has but does not show. */
  async undo(index: number): Promise<void> {
    const list: { id: Id; name: string; uid: string }[] = [];
    for (const [id, names] of this.home.picture.held) {
      const view = this.home.view(id);
      if (view.props === null) continue;
      for (const [name, held] of names) {
        for (const { rev, kind } of held) {
          if (kind !== 'item' || view.visible.get(name)?.rev === rev) continue;
          list.push({ id, name, uid: rev });
        }
      }
    }
    if (list.length === 0) return;
    const { id, name, uid: rev } = list[index % list.length];
    const device = [...this.home.picture.devices.keys()]
      .find((one) => [...this.home.accessOf(one).values()].includes(id));
    if (device === undefined) return;
    const path =
      [...this.home.accessOf(device)].find(([, one]) => one === id)![0];
    const old = this.home.revisions(id, name).find((one) => one.rev === rev)!;
    const { visible } = this.home.view(id);
    const live = [...visible.values()].find(({ uidTag }) =>
      uidTag !== null && uidTag === old.uidTag
    );
    const taken = visible.has(name) &&
      visible.get(name)!.uidTag !== old.uidTag;
    const at = live?.name ?? (taken ? `r${++this.#serial}` : name);
    const uid = await this.#uidOf(device, rev);
    const session = await this.home.vault.unlock(
      USER,
      this.#secrets.get(device)!.password,
    );
    this.used.add(device);
    const found = await session!.collection(path);
    if (typeof found === 'string' || 'kind' in found) return;
    const base = this.#baseOf(this.home, id, at);
    const { result, created } = await this.#write(
      this.home,
      () => ({ name: () => at, base: () => base }),
      () => found.put(at, event(uid, `restored ${++this.#serial}`), {}),
    );
    this.note(`admin restores ${rev} as ${at} -> ${result.kind}`);
    for (const one of created) this.truth.get(one)!.acked = true;
    await this.after();
  }

  async #uidOf(device: Id, rev: Position): Promise<string> {
    const { openContent } = await import('#altay/store/place.ts');
    const { collectionKeys } = await import('#altay/crypto/keys.ts');
    const { id } = this.truth.get(rev)!;
    const entry = this.home.keyringOf(device)!.collections
      .find((one) => one.id === id)!;
    const keys = await collectionKeys(entry);
    const plain = await this.home.store.read((db) =>
      openContent(db, { keys }, rev, 'item')
    );
    return plain.uid!;
  }

  /** Old messages stay under way. */
  async jump(days: number): Promise<void> {
    this.time.advance(days * DAY);
    this.note(`${days} days pass`);
    await this.abandon();
  }

  /** May wait for the peer (7.4, row 4). */
  async cleanUp(role: Role, early = false): Promise<void> {
    if (role === 'facade' && !this.paired) return;
    const node = this.node(role);
    const { store } = node;
    if (early) this.#wasShortened = true;
    void clean(store, early ? { history: 0 } : {}).catch((error) => {
      if (error instanceof Struck || node.store !== store) return;
      if (node !== this.node(role)) return; // a Facade that is gone
      this.fail('0-clean', String(error.stack));
    });
    this.note(`${early ? 'early ' : ''}clean-up at ${role}`);
    await this.after();
  }

  /** Home deletes what lost for so many days. 0 is harsher than any setting. */
  async clear(days: number): Promise<void> {
    const before = seenByApps(this);
    const { store } = this.home;
    const limit = this.home.clock() - days * DAY + 1;
    await store.write((db) =>
      Promise.resolve(store.commit(
        () => clearConflictsBefore(store, db, limit),
        { urgent: true },
      ))
    );
    this.note(`conflicts of more than ${days} days are deleted`);
    checkClearing(this, before);
    await this.after();
  }

  /**
   * Somebody who took over the Facade writes a version of one event that claims to replace all others of that calendar,
   * or only one, and loses at once. Sometimes it also names what Home will write next, which Home must skip. But only if
   * it learns of that at once: what it has written before that is replaced.
   */
  async forge(phone: Phone, path: string, at: number, most = 1e9) {
    const node = this.facade;
    const id = node.accessOf(phone.device).get(path);
    if (!this.paired || id === undefined) return;
    const atOnce = this.network.up && at % 3 === 0 && await this.calm();
    // Calm takes time, and the admin may have decided something.
    if (!node.accessOf(phone.device).has(path)) return;
    const { visible } = node.view(id);
    const names = [...visible.keys()].sort();
    const [name] = names.splice(at % Math.max(1, names.length), 1);
    if (name === undefined) return;
    const { home } = this;
    const { seq } = home.look(readNode);
    const next = await Promise.all(
      Array.from(
        { length: atOnce ? 1 + at % 16 : 0 },
        (_, i) => markOf(`${home.store.run}.${seq + 1 + i}`),
      ),
    );
    const { props } = node.view(id);
    const isOverProps = (at >> 4) % 3 === 0 && props !== null;
    const over = names.slice(0, most).map((one) => visible.get(one)!);
    if (isOverProps) {
      over.unshift(props);
      this.count('forged version that names the properties');
    }
    const entry = node.keyringOf(phone.device)!.collections
      .find((one) => one.id === id)!;
    const marks = over.flatMap(({ mark, replaces }) => [mark, ...replaces]);
    const item = event(`lie${++this.#serial}`, 'forged');
    this.note(`forged at the Facade: ${path}/${name}`);
    await this.#write(
      node,
      () => ({ name: () => name, base: () => over.map(({ rev }) => rev) }),
      () =>
        forge(
          node,
          { ...entry, seals: entry.seals.slice(0, 1) }, // every device has it
          name,
          item,
          [...new Set([...next, ...marks])].slice(0, 100),
        ),
    );
    this.count('forged version that replaces other events');
    if (atOnce) {
      await this.calm();
      this.count('forged version that names what Home writes next');
    }
    await this.after();
  }

  /** Somebody who took over the Facade writes any versions, which lose against everything. */
  async forgeAll(
    phone: Phone,
    path: string,
    versions: { plain: Plain; replaces: Mark[] }[],
  ): Promise<Position[]> {
    const entry = this.facade.keyringOf(phone.device)!.collections
      .find((one) => one.path === path)!;
    const naming = {
      name: (kind: string) => kind === 'props' ? PROPS : 'forged',
      base: () => [],
    };
    const { result } = await this.#write(
      this.facade,
      () => naming,
      () => forgeAll(this.facade, entry, versions),
    );
    await this.after();
    return result;
  }

  /** What an app gets for this path, and which paths it is told of. */
  async told(role: Role, phone: Phone, path: string) {
    const { password } = this.#secrets.get(phone.device)!;
    const session = (await this.node(role).vault.unlock(USER, password))!;
    const found = await session.collection(path);
    return {
      found: typeof found === 'string'
        ? found
        : 'kind' in found
        ? found.kind
        : 'there',
      listed: (await session.collections()).map((one) => one.path).sort(),
    };
  }

  /** It must be harmless (8.5). */
  async exchangeAll(): Promise<void> {
    this.network.forceFull = this.#isNeedless = true;
    this.note('the next exchange is a full one');
    this.network.endSession(); // Otherwise Home would not say `hello`.
    await this.abandon();
  }

  /** Two phones at the two nodes change one event without the link, or the properties of the calendar. */
  async #clash(a: number, b: number, c: number): Promise<void> {
    const [one, two] = [this.phones[a % 3], this.phones[(a + 1 + b % 2) % 3]];
    if (one.wait || two.wait) return;
    if (c % 4) await this.setLink(false);
    one.at = 'home';
    two.at = 'facade';
    const path = PATHS[c % 2];
    const items = [...one.paths.get(path)?.items.keys() ?? []];
    const name = items.length > 0 ? items[b % items.length] : `n${b % 4}`;
    const uid = c % 5 === 0 ? `invite${b % 2}` : undefined;
    const isAboutProps = (b >> 5) % 4 === 0;
    for (const phone of (a >> 4) % 2 ? [one, two] : [two, one]) {
      if (isAboutProps) {
        await this.setProps(phone, path);
        this.time.advance(1000);
        await idle();
        continue;
      }
      const other = c % 5 === 0 && phone === two ? `${name}z` : name;
      if ((a >> 6) % 7 === 0 && phone === two) this.erase(phone, path, other);
      else this.edit(phone, path, other, uid);
      await this.sync(phone, path, { read: (a >> 5) % 2 === 0 });
      this.time.advance(1000);
      await idle();
    }
  }

  /** What an app refreshes: its calendars and those the node lists. */
  #pathsOf(phone: Phone, ...more: string[]): string[] {
    const listed = this.node(phone.at).accessOf(phone.device).keys();
    return [...new Set([...phone.paths.keys(), ...listed, ...more])];
  }

  // Random steps

  async run(steps: readonly Step[]): Promise<void> {
    for (const step of steps) {
      await this.step(step);
      if (this.failures.length > 0) return;
    }
    await this.settle();
  }

  async step({ op, a, b, c, t }: Step): Promise<void> {
    this.time.advance([0, 0, 1, 20, 1000, 4000][t % 6]);
    await idle();
    // Also at a moment that nothing explains: the clock, or a person in the pages.
    if (t % 7 === 0) this.checkNow();
    const phone = this.phones[a % this.phones.length];
    const known = [...phone.paths.keys()];
    const path = known[(c >> 5) % Math.max(1, known.length)] ?? 'p0';
    const anyPath = PATHS[b % PATHS.length];
    const items = [...phone.paths.get(path)?.items.keys() ?? []];
    const name = `n${b % 4}`;
    const send = async () => {
      const how = (c >> 2) % 6;
      if (how === 0) return; // stays local
      if (how === 1) await this.sync(phone, path, { read: false });
      else if (how === 2 && t % 4 === 0) {
        await this.sync(phone, path, { loseReply: true });
      } else await this.sync(phone, path);
    };
    switch (op) {
      case 'edit':
        this.edit(
          phone,
          path,
          c % 4 && items.length ? items[b % items.length] : name,
        );
        await send();
        break;
      case 'invalid':
        this.edit(phone, path, items.length ? items[b % items.length] : name);
        if (c % 4 === 0) await this.setProps(phone, path, true);
        else await this.sync(phone, path, { invalid: true });
        break;
      case 'invite': {
        const uid = `invite${b % 2}`;
        const have = [...phone.paths.get(path)?.items.values() ?? []];
        if (have.some((one) => one.uid === uid)) break;
        this.edit(phone, path, c % 3 ? `${name}x${a % 3}` : uid, uid);
        await send();
        break;
      }
      case 'remove':
        if (items.length) this.erase(phone, path, items[b % items.length]);
        await send();
        break;
      case 'move': {
        const to = known[(c >> 3) % Math.max(1, known.length)] ?? path;
        const item = items[b % Math.max(1, items.length)];
        if (item) await this.move(phone, path, item, to, `m${c % 3}`);
        break;
      }
      case 'sync': {
        const all = this.#pathsOf(phone, anyPath);
        if (c % 5 === 0) {
          await this.sync(phone, path, { uploads: b % 2, read: false });
        } else for (const one of all) await this.sync(phone, one);
        break;
      }
      case 'switch':
        phone.wait = null;
        phone.at = phone.at === 'home' ? 'facade' : 'home';
        this.note(`phone${phone.index} moves to ${phone.at}`);
        break;
      case 'link':
        await this.setLink(!this.network.up);
        break;
      case 'deliver':
        await this.deliver(a % 3 ? 0 : b);
        break;
      case 'burst':
        await this.#burst(2 + b % 40, t % 3 ? 0 : 5);
        break;
      case 'saving':
        await this.#saving(a, b, c);
        break;
      case 'repeat': {
        const { queue } = this.network;
        const envelope = queue[b % Math.max(1, queue.length)];
        if (envelope) queue.splice(c % queue.length, 0, envelope);
        break;
      }
      case 'drop':
        this.network.take(b);
        break;
      case 'timeout':
        this.note('Home gives up waiting');
        await this.abandon();
        break;
      case 'crash':
        await this.crash(a % 2 ? 'home' : 'facade');
        break;
      case 'strike':
        await this.#strike(a % 2 ? 'home' : 'facade', 1 + b % 4);
        break;
      case 'cut':
        await this.#cut(['all', 'merge', 'merge', 'resume'][b % 4], a, c, t);
        break;
      case 'backup':
        this.backup();
        break;
      case 'restore':
        await this.restore(b, c % 2 === 0);
        break;
      case 'replace':
        await this.replaceFacade();
        break;
      case 'unpair':
        await this.unpair();
        break;
      case 'addDevice':
        await this.addDevice(phone);
        break;
      case 'removeDevice':
        await this.removeDevice(phone);
        break;
      case 'access':
        await this.switchAccess(phone, anyPath);
        break;
      case 'addCollection':
        await this.addCollection(anyPath);
        break;
      case 'removeCollection':
        await this.removeCollection(anyPath);
        break;
      case 'key':
        await this.replaceKey(anyPath);
        break;
      case 'props':
        await this.setProps(phone, path);
        break;
      case 'undo':
        await this.undo(b);
        break;
      case 'space':
        await this.cleanUp('facade', true);
        break;
      case 'jump':
        await this.jump([91, 100, 181, 200][b % 4]);
        if (c % 3) await this.cleanUp('home');
        if (c % 4) await this.cleanUp('facade');
        if (c % 5) await this.clear(30);
        break;
      case 'clear':
        await this.clear([0, 0, 30][c % 3]);
        break;
      case 'clash':
        await this.#clash(a, b, c);
        break;
      case 'exchange':
        await this.exchangeAll();
        break;
      case 'forge':
        await this.forge(phone, path, b, c % 3 ? undefined : 1);
        break;
      case 'lie':
        this.#lies = b % 4;
        this.#falsePositions = c % 3;
        await this.abandon();
        break;
      case 'answer':
        await this.answer(b % 4 > 0);
        break;
      case 'cleanup':
        await this.cleanUp(a % 2 ? 'home' : 'facade');
        break;
    }
    await this.after();
  }

  async #burst(messages: number, ms: number): Promise<void> {
    for (let i = 0; i < messages; i++) {
      if (this.network.isStuck()) await this.abandon();
      if (this.network.queue.length === 0) break;
      this.time.advance(ms);
      await this.deliver();
    }
  }

  /** How many things a full exchange has to carry from here. */
  #sizeOf(node: SimNode): number {
    const count = (table: string) =>
      node.look((db) =>
        rows<{ n: number }>(db, `SELECT count(*) AS n FROM ${table}`)[0].n
      );
    // More than one page of removals and devices, whatever the limit is.
    return [
      'revisions',
      'refused',
      'cleared',
      'devices',
      'removed',
      'seal_roots',
      'rejected',
    ]
      .reduce((sum, table) => sum + count(table), 10);
  }

  /**
   * Phones save something before each message of a visit, on one side or on both. The visit has to end all the same, after
   * a number of messages that depends only on what was there when it began.
   */
  async #saving(a: number, b: number, c: number): Promise<void> {
    if (!this.paired || !this.network.up) return;
    const seqs = (one: Cut, other: Cut) =>
      Math.max(0, seqOf(one) - seqOf(other));
    const { fullExchanges } = this.network;
    // One may be going on since an earlier step.
    const wasFull = ['hello', 'all', 'merge', 'resume'].includes(this.phase);
    const left = Math.max(
      seqs(this.home.head, this.facade.cuts.processed),
      seqs(this.facade.head, this.home.cuts.processed),
    );
    // Somebody waits for its end, or nobody does.
    if (c % 2) await this.visit();
    else {
      this.time.advance(EVERY_MS);
      await this.after();
    }
    // Two calls in each turn, a request and an answer for each, and once it may begin again.
    const most = 4 * (2 + left + 1 + MOST_TURNS_AFTER) + 8;
    // At most one page for each thing that a full exchange carries, a request and an answer, and once from the beginning.
    // Home also sends what it has saved while it was still taking.
    const whole = 8 * (this.#sizeOf(this.home) + this.#sizeOf(this.facade));
    const only = ([null, 'home', 'facade'] as const)[(c >> 1) % 3];
    const savers = this.phones.filter(({ at }) => only === null || at === only);
    const isGoingOn = () =>
      this.home.home!.status.checking && !this.network.isStuck() &&
      this.failures.length === 0;
    if (!isGoingOn()) return;
    /** Requests and answers by their call. A copy that `repeat` has made is no message of the two sides. */
    const messages = new Set<string>();
    for (let i = 0; isGoingOn(); i++) {
      const phone = savers[(a + i) % Math.max(1, savers.length)];
      const path = [...phone?.paths.keys() ?? []][b % 2];
      if (path !== undefined && phone.wait === null) {
        this.edit(phone, path, `s${(b + i) % 8}`);
        await this.sync(phone, path, { read: false });
        await this.after();
      }
      const [next] = this.network.queue;
      if (next !== undefined && next.name !== 'wake') {
        messages.add(`${next.to} ${next.id}`);
      }
      if (this.network.queue.length > 0) await this.deliver();
      else {
        // Home stays for a moment, and somebody always comes before that is over.
        this.time.advance(LINGER_MS - 1);
        await this.after();
        if (savers.length === 0) this.time.advance(1);
      }
      const isFull = wasFull ||
        this.network.fullExchanges > fullExchanges;
      const limit = most + (isFull ? whole : 0);
      if (messages.size > limit) {
        return this.fail(
          '5-busy',
          `after ${messages.size} messages, with ${left} at first`,
        );
      }
      if (i > 20 * limit) return this.fail('5-busy', 'it only waits');
    }
    this.count(`visit while phones save${c % 2 ? ', and somebody waits' : ''}`);
  }

  /** The process ends just before one of its next commits, wherever that is. */
  async #strike(role: Role, commits: number): Promise<void> {
    const node = this.node(role);
    node.strikeIn = commits;
    for (let i = 0; i < 20 && !node.struck; i++) {
      if (this.network.isStuck()) await this.abandon();
      if (this.network.queue.length === 0) break;
      await this.deliver();
    }
    node.strikeIn = 0;
    if (node.struck) await this.crash(role);
  }

  /** Runs up to a point in a full exchange and breaks it off there. */
  async #cut(phase: string, a: number, c: number, t: number): Promise<void> {
    await this.setLink(true);
    await this.visit();
    for (let i = 0; i < 40 && this.phase !== phase; i++) {
      if (this.network.isStuck()) await this.abandon();
      if (this.network.queue.length === 0) break;
      await this.deliver();
    }
    const more = this.phase === phase ? a % 4 : 0;
    for (let i = 0; i < more; i++) await this.deliver();
    if (c % 3 === 0) {
      const phone = this.phones[(c >> 2) % this.phones.length];
      for (const path of this.#pathsOf(phone)) await this.sync(phone, path);
    }
    if (c % 5 === 0) await this.switchAccess(this.phones[c % 3], PATHS[t % 2]);
    if (c % 7 === 0) this.backup();
    const how = (t >> 3) % 7;
    if (how === 0) await this.crash('home');
    else if (how === 1) await this.crash('facade');
    else if (how <= 3) await this.restore(a >> 2, how === 2);
    else if (how === 4) this.network.take(0);
    else if (how === 5) await this.abandon();
    else await this.setLink(false);
  }

  // The end of a run

  async settle(): Promise<void> {
    this.note('--- settle');
    this.#lies = this.#falsePositions = 0;
    if (!this.paired) {
      if (this.#config.seed % 2) await this.replaceFacade();
      else {
        for (const phone of this.phones) {
          phone.wait = null;
          phone.at = 'home';
        }
      }
    }
    await this.setLink(true);
    let ok = await this.calm();
    for (let round = 0; round < 2 && ok; round++) {
      for (const phone of this.phones) {
        for (const path of this.#pathsOf(phone, ...PATHS)) {
          await this.#syncPatiently(phone, path);
        }
      }
      ok = await this.calm();
    }
    if (!ok) {
      this.fail('5-link', 'the exchange never comes to rest');
      return;
    }
    checkSettled(this);
    checkConflictsCleared(this);
    checkUses(this);
    // What waited for something else goes with the clean-up at the latest.
    for (const role of ['home', 'facade', 'home'] as const) {
      await this.cleanUp(role);
      await this.calm();
    }
    if (this.paired) checkSameState(this);
    checkNothingLeft(this);
  }

  /** Tries again like an app does after 503, with the link working. */
  async #syncPatiently(phone: Phone, path: string): Promise<void> {
    if (!this.node(phone.at).picture.devices.has(phone.device)) return;
    for (let tries = 1; tries <= 5; tries++) {
      const { answers } = phone;
      await this.sync(phone, path);
      await this.calm();
      if (phone.answers > answers) return;
      this.count('read refused with a working link');
      // Only Home can say that a path is no more, and the Facade cannot ask it (amendment 34).
      const isKnown = this.node(phone.at).accessOf(phone.device).has(path);
      if (phone.at === 'facade' && !isKnown) {
        this.note(`phone${phone.index} goes home to ask for ${path}`);
        phone.wait = null;
        phone.at = 'home';
      }
      this.time.advance(65_000);
      await this.after();
    }
    this.fail('5-read', `phone${phone.index} never gets ${path}`);
    phone.wait = null;
  }
}
