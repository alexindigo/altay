// Home, Facade, phones, clocks and network. Every random step is a plain value,
// so a failing run can be repeated and shortened.

import type { Kind, Mutation, Position, Revision } from './choose.ts';
import {
  type Cleared,
  type Condition,
  DAY,
  type DeviceRecord,
  type Hooks,
  Node,
  PROPS,
  type Role,
  type Store,
  type Token,
} from './node.ts';
import { describe, Link, type Need } from './link.ts';
import {
  checkCleared,
  checkClearing,
  checkNotTooEarly,
  checkPropsStay,
  checkRemovedDevices,
  checkSettled,
  judgeListing,
  seenByApps,
} from './checks.ts';

export interface Step {
  readonly op: string;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly t: number;
}

export interface Config {
  readonly seed: number;
  readonly mutation?: Mutation;
  readonly shorten?: boolean; // half the phones shorten ETags
  readonly plain?: boolean; // fixed cases: no offsets, all phones careful
  /** Conflicts are cleared (7.5), and refused edits are kept (8.3). */
  readonly clears?: boolean;
  /** Home checks in instead of staying connected (amendment 34). */
  readonly visits?: boolean;
}

export interface Failure {
  readonly code: string;
  readonly detail: string;
}

/** What really happened to one revision, kept outside the nodes. */
export interface Truth {
  readonly rev: Position;
  readonly node: Role;
  readonly id: string;
  readonly name: string;
  readonly kind: Kind;
  readonly time: number;
  readonly written: number; // world clock
  readonly invalid: boolean;
  readonly marks: readonly Position[]; // its `replaces`
  readonly knew: ReadonlySet<Position>; // versions its author built on
  acked: boolean;
  atHome: boolean; // Home has had it, as far as Home itself can know
  atFacade: boolean; // the present Facade has had it
  met: number | null; // world clock: since when both nodes have had it
  lost: string | null; // an allowed exception
  missing: number | null; // clock of the last restored backup that lacked it
  wasLost: boolean; // a restored Home lacked it, perhaps only for a while
  cleaned: boolean; // the present Facade removed it because of its age
  // Some Facade once did, and nothing that knew it was left there. Otherwise it
  // is only as true as what was left: when that is lost, nobody follows this one.
  expired: boolean;
  /**
   * Home deleted it as a conflict, because one of `winners` was shown instead.
   * More than one if a restored Home did it again. `others`: what Home had
   * under that name.
   */
  cleared: {
    revision: Revision;
    winners: Position[];
    others: Set<Position>;
    atFacade: boolean; // the present Facade knows
  } | null;
  readonly uid: string | null;
}

export interface Copy {
  etag: Position | null;
  uid: string | null;
  dirty: 'no' | 'new' | 'edit' | 'deleted';
}

export interface PhonePath {
  token: Token | null;
  items: Map<string, Copy>;
  /** Revisions the phone was shown, or wrote after its last listing. */
  seen: Map<string, Map<Position, 'listing' | 'write'>>;
}

export interface Phone {
  readonly index: number;
  device: string;
  at: Role;
  careful: boolean; // sends conditions and tokens
  readonly shortens: boolean; // cuts ETags to 255 characters
  paths: Map<string, PhonePath>;
  wait: Wait | null;
  /** By path: what the Facade refused last, and its question to Home. */
  readonly refused: Map<string, { token: Token | null; need: Need }>;
  answers: number; // listings and 404s received
  fullLists: number;
}

interface Wait {
  readonly path: string;
  readonly token: Token | null;
  readonly need: Need;
  readonly until: number;
}

interface Backup {
  readonly store: Store;
  readonly clock: number;
  readonly pairing: number;
  readonly known: ReadonlySet<string>;
  readonly had: ReadonlySet<Position>;
}

/** An access change the admin made. */
export interface Grant {
  readonly device: string;
  readonly id: string;
  readonly gives: boolean;
  readonly at: Position;
  reached: boolean; // the present Facade has a record that includes it
  listed: boolean; // case 4 of 10.1 took it back, and the web UI says so
}

export interface Listing {
  readonly id: string;
  readonly before: ReadonlyMap<string, Copy>;
}

const PATHS = ['p0', 'p1', 'p2'];
const START = 400 * DAY;

export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** Steps and their weights. `RARE` ones are switched on per run. */
const OFTEN: readonly [string, number][] = [
  ['edit', 16],
  ['remove', 6],
  ['invite', 4],
  ['sync', 16],
  ['switch', 7],
  ['link', 4],
  ['deliver', 26],
  ['burst', 7],
];
const RARE: readonly [string, number][] = [
  ['move', 4],
  ['props', 3],
  ['repeat', 4],
  ['drop', 3],
  ['timeout', 3],
  ['crash', 4],
  ['addDevice', 3],
  ['removeDevice', 2],
  ['access', 3],
  ['addCollection', 2],
  ['removeCollection', 1],
  ['key', 3],
  ['jump', 2],
  ['cleanup', 3],
  ['undo', 3],
  ['space', 3],
];
/** Steps after which something may be lost for good. */
const LOSS: readonly [string, number][] = [
  ['backup', 4],
  ['restore', 3],
  ['replace', 1],
  ['unpair', 1],
  ['invalid', 2],
];
/** With `--stress` these are frequent; `cut` interrupts an exchange. */
const STRESS: readonly [string, number][] = [
  ['backup', 9],
  ['restore', 7],
  ['replace', 3],
  ['access', 10],
  ['cut', 14],
];
/** In runs with `clears`: conflicts are made more often, and cleared. */
const CLEARS: readonly [string, number][] = [
  ['clear', 10],
  ['clash', 10],
  ['exchange', 4],
  ['forge', 4],
];
export const OPS = [...OFTEN, ...RARE, ...LOSS, ...CLEARS].map(([op]) => op);

/** Two of five runs have no `LOSS` step at all. */
export function makeSteps(
  seed: number,
  count: number,
  allowed: (op: string) => boolean = () => true,
  stress = false,
  clears = false,
): Step[] {
  const next = random(seed ^ 0x5bd1e995);
  const share = next() % 5;
  const ops = OFTEN.filter(([op]) => allowed(op));
  for (const o of RARE) {
    const on = share % 2 === 0 ? next() % 4 === 0 : next() % 2 === 0;
    if (on && allowed(o[0])) ops.push(o);
  }
  for (const o of LOSS) {
    const on = next() % 2 === 0;
    if (on && share > 1 && allowed(o[0])) ops.push(o);
  }
  if (stress) {
    const names = STRESS.map(([op]) => op);
    ops.splice(0, ops.length, ...ops.filter(([op]) => !names.includes(op)));
    ops.push(...STRESS.filter(([op]) => allowed(op)));
  }
  if (clears) ops.push(...CLEARS.filter(([op]) => allowed(op)));
  const total = ops.reduce((n, [, w]) => n + w, 0);
  const steps: Step[] = [];
  for (let i = 0; i < count; i++) {
    let w = next() % total;
    let k = 0;
    while (w >= ops[k][1]) w -= ops[k++][1];
    steps.push({
      op: ops[k][0],
      a: next() % 1024,
      b: next() % 1024,
      c: next() % 1024,
      t: next() % 1024,
    });
  }
  return steps;
}

export class World implements Hooks {
  clock = START;
  home: Node;
  facade: Node;
  link: Link;
  readonly mutation: Mutation;
  readonly phones: Phone[] = [];
  readonly truth = new Map<Position, Truth>();
  readonly failures: Failure[] = [];
  readonly counts = new Map<string, number>();
  readonly removedDevices = new Set<string>();
  readonly known: Record<Role, Set<string>> = {
    home: new Set(),
    facade: new Set(),
  };
  readonly had = new Set<string>(); // devices this Facade has had
  /** Collections the admin gave up, with the reason. */
  readonly given = new Map<string, string>();
  readonly grants: Grant[] = [];
  /** Which of them a device record stands for. */
  private readonly records = new WeakMap<DeviceRecord, Grant[]>();
  /** What happened that can lose something: the class of this run. */
  readonly losses = new Set<string>();
  trace: string[] | null = null;
  private fresh: Position[] = [];
  private backups: Backup[] = [];
  private readonly usedPaths = new Set<string>();
  private pairing = 1;
  private serial = 0;
  private refusals = 0;
  /** Which collections had properties, by the state of a node: a new one begins anew. */
  readonly hadProps = new WeakMap<object, Set<string>>();
  private shortening = false; // the Facade runs out of space
  private readonly forged = new Set<Position>();
  private offsets: Record<Role, number> = { home: 0, facade: 0 };

  constructor(readonly config: Config) {
    this.mutation = config.mutation ?? 0;
    const next = random(config.seed ^ 0x2545f491);
    const plain = config.plain ?? false;
    if (!plain) {
      const list = [0, 0, 0, 5000, -5000, 3_600_000, -DAY, DAY];
      this.offsets = {
        home: list[next() % list.length],
        facade: list[next() % list.length],
      };
    }
    this.home = this.newNode('home');
    this.facade = this.newNode('facade');
    this.link = new Link(
      this.home,
      this.facade,
      () => this.clock,
      plain ? 2 : 1 + next() % 4,
      this.mutation,
      (text) => this.note(`    ${text}`),
      config.visits,
    );
    if (config.clears) this.link.forge = () => this.falseMarks();
    for (let i = 0; i < 3; i++) {
      this.addAtHome(`d${i}`);
      this.phones.push({
        index: i,
        device: `d${i}`,
        at: 'home',
        careful: plain || i < 2 || next() % 3 > 0,
        shortens: (config.shorten ?? false) && next() % 2 === 0,
        paths: new Map(),
        wait: null,
        refused: new Map(),
        answers: 0,
        fullLists: 0,
      });
    }
    this.addCollection('p0');
    this.addCollection('p1');
    if (plain || next() % 8 > 0) {
      this.link.up = true;
      this.calm();
      for (const p of this.phones) {
        for (const path of PATHS) this.sync(p, path);
      }
      this.calm();
    }
  }

  // --- Helpers -------------------------------------------------------------

  note(text: string): void {
    this.trace?.push(text);
  }

  fail(code: string, detail: string): void {
    if (this.failures.some((f) => f.code === code)) return;
    this.failures.push({ code, detail });
    this.note(`!!! ${code}: ${detail}`);
  }

  count(what: string): void {
    this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
  }

  private freshId(prefix: string): string {
    return `${prefix}${++this.serial}`;
  }

  /** Short random run names, so ASCII order says nothing about age. */
  runName(role: Role): string {
    const n = random(this.config.seed + ++this.serial * 7919)();
    const letters = 'abcdefghjkmnpqrs';
    const mark = letters[n % 16] + letters[(n >>> 4) % 16];
    return `${mark}${role === 'home' ? 'H' : 'F'}${this.serial}`;
  }

  private newNode(role: Role): Node {
    const clock = () => this.clock + this.offsets[role];
    return new Node(role, this.runName(role), clock, this, this.mutation);
  }

  node(role: Role): Node {
    return role === 'home' ? this.home : this.facade;
  }

  get paired(): boolean {
    return this.home.s.paired;
  }

  created(node: Node, r: Revision, base: readonly Position[]): void {
    const knew = new Set<Position>();
    for (const b of base) {
      knew.add(b);
      for (const p of this.truth.get(b)?.knew ?? []) knew.add(p);
    }
    this.truth.set(r.rev, {
      rev: r.rev,
      node: node.role,
      id: r.collection,
      name: r.name,
      kind: r.kind,
      time: r.time,
      written: this.clock,
      invalid: r.invalid,
      marks: r.replaces,
      knew,
      acked: false,
      atHome: node.role === 'home',
      atFacade: node.role === 'facade',
      met: !this.paired ? this.clock : null,
      lost: null,
      missing: null,
      wasLost: false,
      cleaned: false,
      expired: false,
      cleared: null,
      uid: r.uidTag,
    });
    if (r.invalid) this.losses.add('rejection');
    this.fresh.push(r.rev);
    this.note(
      `    ${r.rev} = ${r.kind} ${r.collection}/${r.name}` +
        (r.uidTag ? ` uid ${r.uidTag}` : '') +
        ` replaces [${r.replaces.join(' ')}]` +
        ` key ${r.key}` + (r.invalid ? ' invalid' : '') +
        ` time ${r.time - START}`,
    );
  }

  conflictCleared(revision: Revision, winner: Position): void {
    const t = this.truth.get(revision.rev)!;
    const others = new Set<Position>();
    t.cleared ??= { revision, winners: [], others, atFacade: false };
    for (const r of this.home.revisions(revision.collection, revision.name)) {
      t.cleared.others.add(r.rev);
    }
    if (!t.cleared.winners.includes(winner)) t.cleared.winners.push(winner);
    this.count(
      `conflict cleared${this.link.up ? '' : ', link down'}` +
        (this.paired ? '' : ', no Facade'),
    );
    this.note(`    ${revision.rev} is cleared, ${winner} beats it`);
  }

  clearedAt(node: Node, rev: Position): void {
    checkCleared(this, node, rev);
  }

  /**
   * What a Facade that was taken over could send: a mark for something that is
   * shown, and a true mark that names something that is shown.
   */
  private falseMarks(): Cleared[] {
    const { s } = this.home;
    const marks: Cleared[] = [];
    for (const id of s.held.keys()) {
      const shown = [...this.home.view(id).visible.values()];
      if (shown.length === 0) continue;
      const r = shown[this.clock % shown.length];
      marks.push({ collection: id, rev: r.rev, replaces: r.replaces });
      this.forged.add(r.rev);
      this.count('false mark sent');
      const [known] = s.cleared.get(id) ?? [];
      if (!known) continue;
      const replaces = [...known[1], r.rev];
      marks.push({ collection: id, rev: known[0], replaces });
      this.count('true mark sent with a false list');
    }
    return marks;
  }

  falseMark(rev: Position): void {
    this.count('false mark ignored and reported');
    if (this.forged.has(rev)) return;
    this.fail('8-ignored', `Home ignores the mark of ${rev}, which is true`);
  }

  /** A full exchange that nothing asks for; it must be harmless (8.5). */
  exchange(): void {
    this.link.forceFull = true;
    this.link.abandon();
    this.note('the next exchange is a full one');
  }

  refusedEdit(node: Node): number | null {
    if (!this.config.clears) return null;
    this.count(`refused edit kept at ${node.role}`);
    return ++this.refusals;
  }

  viewName(): string {
    return this.freshId('v');
  }

  recordMade(record: DeviceRecord, bases: readonly DeviceRecord[]): void {
    const counts = new Set(bases.flatMap((b) => this.records.get(b) ?? []));
    this.records.set(record, this.grants.filter((g) => counts.has(g)));
  }

  /** The record that Home has for this device includes this change. */
  includedAtHome(g: Grant): boolean {
    const record = this.home.s.devices.get(g.device);
    return !!record && !!this.records.get(record)?.includes(g);
  }

  recordStored(node: Node, record: DeviceRecord): void {
    if (node.role !== 'facade') return;
    for (const g of this.records.get(record) ?? []) g.reached = true;
  }

  removed(node: Node, rev: Position): void {
    if (!this.shortening) checkNotTooEarly(this, node, rev);
    if (node.role !== 'facade') return;
    const t = this.truth.get(rev)!;
    t.cleaned = true;
    // A deleted conflict is not gone because of its age.
    if (node.s.cleared.get(t.id)?.has(rev)) return;
    const left = [...node.s.held.get(t.id)?.values() ?? []].flat();
    t.expired ||= !left.some((r) => this.truth.get(r.rev)!.knew.has(rev));
  }

  /** 10.1, case 4. */
  listed(device: string, id: string): void {
    for (const g of this.grants) {
      if (g.device === device && g.id === id && g.gives) g.listed = true;
    }
    this.note(`    listed: ${device} has no access to ${id}`);
  }

  stored(node: Node, r: Revision): void {
    const t = this.truth.get(r.rev)!;
    if (node.role === 'facade') t.atFacade = true;
    else {
      t.atHome = true;
      t.missing = null;
    }
    t.met ??= this.clock;
    t.lost = null;
    t.cleaned = false;
  }

  /** The author got a success reply for everything written since last time. */
  private acknowledge(): Position[] {
    const list = this.fresh;
    for (const p of list) this.truth.get(p)!.acked = true;
    this.fresh = [];
    return list;
  }

  // --- Phones --------------------------------------------------------------

  private phonePath(phone: Phone, path: string): PhonePath {
    let p = phone.paths.get(path);
    if (!p) {
      p = { token: null, items: new Map(), seen: new Map() };
      phone.paths.set(path, p);
    }
    return p;
  }

  private see(
    p: PhonePath,
    name: string,
    rev: Position,
    how: 'listing' | 'write',
  ): void {
    let map = p.seen.get(name);
    if (!map) p.seen.set(name, map = new Map());
    if (map.get(rev) !== 'listing') map.set(rev, how);
  }

  private reachable(phone: Phone): boolean {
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
        uid: uid ?? this.freshId('u'),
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

  /** Like DAVx5: local changes first, then the listing. */
  sync(
    phone: Phone,
    path: string,
    how: {
      uploads?: number;
      read?: boolean;
      loseReply?: boolean;
      invalid?: boolean;
    } = {},
  ): void {
    if (phone.wait || !this.reachable(phone)) return;
    const node = this.node(phone.at);
    const p = this.phonePath(phone, path);
    let left = how.uploads ?? Infinity;
    for (const [name, copy] of [...p.items]) {
      if (copy.dirty === 'no') continue;
      if (left-- <= 0) return;
      const when = !phone.careful
        ? {}
        : copy.etag
        ? this.condition(phone, copy.etag)
        : { noneMatch: true };
      const gone = copy.dirty === 'deleted';
      const reply = gone
        ? node.remove(phone.device, path, name, when)
        : node.put(phone.device, path, name, {
          uid: copy.uid,
          body: ++this.serial,
          invalid: how.invalid && phone.at === 'facade',
        }, when);
      this.note(
        `phone${phone.index} ${gone ? 'DELETE' : 'PUT'} ${path}/${name} at ` +
          `${phone.at} ${describeCondition(when)} -> ${reply.status}`,
      );
      if (how.loseReply) {
        this.note('    the reply is lost');
        this.fresh = [];
        return;
      }
      if (reply.status === 401 || reply.status === 503) return;
      if (reply.status === 200) {
        this.acknowledge();
        this.see(p, name, reply.rev!, 'write');
        this.checkShown(phone, path, name, gone, reply.rev!);
        if (gone) {
          p.items.delete(name);
        } else {
          copy.etag = reply.rev!;
          copy.dirty = 'no';
        }
      } else {
        // The local change is dropped; the listing brings what is newer.
        if (!gone && reply.status !== 412) {
          this.count(`edit refused with ${reply.status}`);
        }
        if (copy.dirty === 'new') p.items.delete(name);
        else copy.dirty = 'no';
      }
    }
    if (how.read ?? true) this.read(phone, path);
  }

  /** The whole ETag, or what is left of it after 255 characters. */
  private condition(phone: Phone, match: Position): Condition {
    const marks = this.truth.get(match)!.marks;
    // `"`, 26 characters of the run, the point, the number, `~`, 12 per mark.
    const digits = match.length - match.lastIndexOf('.') - 1;
    const room = Math.floor((255 - 29 - digits) / 12);
    return { match, marks: phone.shortens ? marks.slice(0, room) : marks };
  }

  /** Check 6: an accepted write is visible at that node at once. */
  private checkShown(
    phone: Phone,
    path: string,
    name: string,
    gone: boolean,
    rev: Position,
  ): void {
    const node = this.node(phone.at);
    const id = node.access(phone.device, path);
    const shown = node.view(String(id)).visible.get(name)?.rev;
    if (gone ? shown === undefined : shown === rev) return;
    const collection = String(id);
    const view = node.view(collection);
    // Hidden by 7.3: the version that wins this name by 7.2, maybe this edit.
    const hidden = gone ? undefined : view.hidden.find((h) => h.name === name);
    const over = [...view.visible.values()]
      .find((v) => v.uidTag === hidden?.uidTag)?.rev;
    const winner = shown ?? (hidden?.rev === rev ? over : hidden?.rev);
    const { knew } = this.truth.get(rev)!;
    if (winner && !knew.has(winner) && !(over && knew.has(over))) {
      if (this.truth.get(winner)!.cleared) {
        this.count('cleared version shown until the link is back');
      }
      this.count('accepted edit that loses at once (check 6)');
      return;
    }
    this.fail('6', `${rev} accepted, but ${shown} is shown`);
  }

  private read(phone: Phone, path: string): void {
    const node = this.node(phone.at);
    const p = this.phonePath(phone, path);
    const id = node.access(phone.device, path);
    if (id === 401 || id === 503) return;
    const token = phone.careful ? p.token : null;
    const ahead = token !== null && this.mutation !== 9 && !node.covers(token);
    if (
      this.paired && this.config.visits && phone.at === 'facade' &&
      (id === 'not in keyring' || ahead)
    ) {
      // The token is older than the question that it brought. Once that is answered, nobody has what is missing.
      const before = phone.refused.get(path);
      const isSame = JSON.stringify(before?.token) === JSON.stringify(token);
      if (id !== 'not in keyring' && isSame && before!.need.done) {
        this.answer(phone, path, id, token);
        return;
      }
      this.note(`phone${phone.index} reads ${path} at facade: 503`);
      if (before) this.link.drop(before.need);
      phone.refused.set(path, { token, need: this.link.catchUp('facade') });
      return;
    }
    if (this.paired && (id === 'not in keyring' || ahead)) {
      const why = ahead ? 'behind' : 'path unknown';
      this.note(
        `phone${phone.index} reads ${path} at ${phone.at}: ${why}, ` +
          (this.link.up ? 'waits' : '503'),
      );
      if (!this.link.up) return;
      const need = this.link.catchUp(phone.at);
      phone.wait = { path, token, need, until: this.clock + 5000 };
      return;
    }
    this.answer(phone, path, id, token);
  }

  private answer(
    phone: Phone,
    path: string,
    id: string | number,
    token: Token | null,
  ): void {
    if (typeof id === 'number' || id === 'not in keyring') {
      this.pathGone(phone, path);
    } else {
      this.list(phone, path, id, token);
    }
  }

  private pathGone(phone: Phone, path: string): void {
    const old = phone.paths.get(path);
    phone.paths.delete(path);
    phone.answers++;
    if (!old?.token || !phone.careful) return;
    this.note(`phone${phone.index} ${path} at ${phone.at}: 404`);
    const access = this.home.s.devices.get(phone.device)?.access[path];
    const { id } = old.token;
    const taken = this.grants.some((g) =>
      g.device === phone.device && g.id === id && !g.gives
    );
    if (taken) return; // 404 was true for a while
    if (this.propsAreLost(id)) {
      this.count('phone had seen: a calendar whose `props` are lost');
      return; // without `props` it does not exist (6)
    }
    const removed = this.node(phone.at).s.removedCollections.has(id);
    if (phone.at === 'facade' && access === id && !removed) {
      this.fail(
        '4-collection',
        `phone${phone.index} saw ${path}, the Facade answers 404`,
      );
    }
  }

  /** This node had it, or something valid that was built on it. */
  private knownThere(node: Node, id: string, rev: Position): boolean {
    if (node.contains(rev) || node.peerProcessed(rev)) return true;
    const held = [...node.s.held.get(id)?.values() ?? []].flat();
    return held.some((r) =>
      r.rev === rev || !r.invalid && r.replaces.includes(rev)
    );
  }

  /** Every `props` revision of this collection is lost with a node. */
  private propsAreLost(id: string): boolean {
    const all = [...this.truth.values()].filter((t) =>
      t.id === id && t.kind === 'props'
    );
    return all.length > 0 && all.every((t) => t.lost !== null || t.invalid);
  }

  private list(
    phone: Phone,
    path: string,
    id: string,
    token: Token | null,
  ): void {
    const node = this.node(phone.at);
    const p = this.phonePath(phone, path);
    const names = token ? node.changes(id, token) : null;
    const visible = node.view(id).visible;
    const before = new Map(p.items);
    phone.answers++;
    if (names === null) {
      p.items.clear();
      phone.fullLists++;
    }
    for (const name of names ?? visible.keys()) {
      const r = visible.get(name);
      if (!r) p.items.delete(name);
      else p.items.set(name, { etag: r.rev, uid: r.uidTag, dirty: 'no' });
    }
    p.token = phone.careful ? node.token(id) : null;
    this.note(
      `phone${phone.index} lists ${path} at ${phone.at} ` +
        (names ? 'since token' : 'in full') + `: ` +
        [...p.items].map(([n, c]) => `${n}=${c.etag}`).join(' '),
    );
    if (phone.careful) judgeListing(this, phone, p, node, { id, before });
    for (const r of visible.values()) {
      if (!node.opens(phone.device, r)) {
        this.fail(
          '6-key',
          `${phone.device} cannot open ${r.rev} (key ${r.key}) at ${phone.at}`,
        );
      }
      this.see(p, r.name, r.rev, 'listing');
    }
    for (const [name, map] of p.seen) {
      const { shown } = node.choice(id, name);
      if (shown?.kind === 'deleted') map.set(shown.rev, 'listing');
      // An own write stays one until a listing could contain it.
      for (const rev of map.keys()) {
        if (this.knownThere(node, id, rev)) map.set(rev, 'listing');
      }
    }
  }

  private answerWaits(): void {
    for (const phone of this.phones) {
      const w = phone.wait;
      if (!w) continue;
      const node = this.node(phone.at);
      const id = node.access(phone.device, w.path);
      const ready = id !== 'not in keyring' &&
        (!w.token || node.covers(w.token));
      if (ready || !this.paired || w.need.done) {
        this.link.drop(w.need);
        phone.wait = null;
        if (id === 401 || id === 503) continue;
        this.answer(phone, w.path, id, w.token);
      } else if (this.clock >= w.until || !this.link.up) {
        this.link.drop(w.need);
        phone.wait = null;
        this.note(`phone${phone.index} gets 503`);
      }
    }
  }

  private dropWaits(role: Role): void {
    for (const p of this.phones) if (p.at === role) this.stopWait(p);
  }

  private stopWait(phone: Phone): void {
    if (phone.wait) this.link.drop(phone.wait.need);
    phone.wait = null;
  }

  move(
    phone: Phone,
    from: string,
    name: string,
    to: string,
    newName: string,
  ): void {
    if (phone.wait || !this.reachable(phone)) return;
    const source = this.phonePath(phone, from);
    const copy = source.items.get(name);
    const target = this.phonePath(phone, to);
    if (!copy?.etag || copy.dirty !== 'no' || target.items.has(newName)) return;
    const reply = this.node(phone.at).move(
      phone.device,
      { path: from, name, etag: copy.etag },
      { path: to, name: newName },
    );
    this.note(
      `phone${phone.index} MOVE ${from}/${name} to ${to}/${newName} at ` +
        `${phone.at} -> ${reply.status}`,
    );
    if (reply.status !== 200) return;
    for (const rev of this.acknowledge()) {
      const t = this.truth.get(rev)!;
      if (rev === reply.rev) this.see(target, newName, rev, 'write');
      else if (t.name === name) this.see(source, name, rev, 'write');
    }
    source.items.delete(name);
    target.items.set(newName, { ...copy, etag: reply.rev! });
  }

  setProps(phone: Phone, path: string, invalid = false): void {
    if (!this.reachable(phone)) return;
    const reply = this.node(phone.at).setProps(
      phone.device,
      path,
      ++this.serial,
      invalid && phone.at === 'facade',
    );
    this.note(
      `phone${phone.index} props ${path} at ${phone.at} -> ${reply.status}`,
    );
    this.acknowledge();
  }

  // --- Network -------------------------------------------------------------

  setLink(up: boolean): void {
    if (this.link.up === up) return;
    this.link.up = up;
    if (!up) this.link.abandon();
    this.note(`link ${up ? 'up' : 'down'}`);
    this.after();
  }

  deliver(index = 0): void {
    if (!this.link.up) return;
    const e = this.link.take(index);
    if (!e) return;
    this.note(`deliver ${describe(e)}`);
    this.link.deliver(e);
    this.after();
  }

  /** What follows every step at once. */
  private after(): void {
    this.fresh = [];
    this.link.react();
    this.answerWaits();
    checkRemovedDevices(this);
    checkPropsStay(this);
  }

  /** Delivers in order until nothing is left. */
  calm(limit = 3000): boolean {
    if (!this.paired || !this.link.up) return true;
    // Nothing at Home knows of what is new at the Facade.
    this.link.visit();
    for (let i = 0; i < limit; i++) {
      this.finishSplit();
      this.after();
      if (this.link.phase === 'stopped') this.agree();
      else if (this.link.quiet()) return true;
      else if (this.link.stuck()) this.link.abandon();
      else this.deliver();
    }
    return false;
  }

  finishSplit(): void {
    if (this.mutation !== 6) return;
    this.home.finishSplit();
    this.facade.finishSplit();
  }

  /** 10.1: the admin accepts that Home cannot open a collection. */
  agree(): void {
    if (this.link.phase !== 'stopped') return;
    for (const [id, revs] of this.link.unopened) {
      const opensAll = revs.every((r) =>
        [...this.facade.s.devices.values()].some((d) =>
          this.home.s.devices.has(d.device) &&
          d.seals[id]?.includes(r.key)
        )
      );
      this.given.set(id, opensAll ? 'root was recoverable' : 'root is lost');
      this.home.removeCollection(id);
      this.note(`admin gives up ${id}`);
    }
    this.link.phase = 'off';
  }

  // --- Lifecycle -----------------------------------------------------------

  crash(role: Role): void {
    this.node(role).restart(this.runName(role));
    this.link.abandon();
    if (role === 'facade') this.link.endSession();
    this.dropWaits(role);
    this.note(`${role} crashes, new run ${this.node(role).run}`);
  }

  backup(): void {
    if (this.backups.length > 2) this.backups.shift();
    this.backups.push({
      store: this.home.s.clone(),
      clock: this.clock,
      pairing: this.pairing,
      known: new Set(this.known.home),
      had: new Set(
        [...this.truth.values()].filter((t) => t.atHome).map((t) => t.rev),
      ),
    });
    this.note(`backup ${this.backups.length - 1} of Home`);
  }

  restore(index = 0): void {
    if (this.backups.length === 0 || !this.paired) return;
    const b = this.backups[index % this.backups.length];
    // 10.2: a backup from before this Facade was paired has no link keys.
    const otherPairing = b.pairing !== this.pairing;
    if (otherPairing) this.loseFacade();
    this.losses.add('restore');
    this.home.restart(this.runName('home'), b.store.clone());
    const held = new Set(this.home.heldNow().map(({ rev }) => rev));
    for (const t of this.truth.values()) {
      if (!b.had.has(t.rev)) {
        t.missing ??= b.clock;
        t.wasLost = true;
      }
      t.atHome = b.had.has(t.rev);
      if (t.atHome) t.lost = null;
      // Not when it had only been there once, and had expired by then.
      if (held.has(t.rev)) t.missing = null;
      if (!t.atHome && !t.atFacade) t.lost ??= 'restored Home';
    }
    this.known.home.clear();
    for (const d of b.known) this.known.home.add(d);
    for (const d of this.removedDevices) {
      if (this.known.home.has(d) || this.known.facade.has(d)) continue;
      this.removedDevices.delete(d);
      this.count('removal of a device lost with a restored Home');
    }
    this.link.abandon();
    this.link.phase = 'off';
    this.dropWaits('home');
    this.note(
      `Home restored from backup, head ${this.home.s.head}, new run ` +
        this.home.run,
    );
    if (otherPairing) this.newFacade();
  }

  private loseFacade(): void {
    for (const t of this.truth.values()) {
      if (!t.atHome) t.lost ??= 'lost Facade';
      if (t.cleared) t.cleared.atFacade = false;
      t.atFacade = false;
    }
    for (const d of this.removedDevices) {
      if (this.known.home.has(d)) continue;
      this.removedDevices.delete(d);
      this.count('removal of a device lost with a restored Home');
    }
    for (const g of this.grants) g.reached = false;
    this.losses.add('lost Facade');
    this.dropWaits('facade');
    this.known.facade.clear();
    this.had.clear();
  }

  replaceFacade(): void {
    if (this.paired) this.loseFacade();
    this.newFacade();
  }

  private newFacade(): void {
    this.pairing++;
    // The days begin again: this Facade has confirmed nothing yet.
    for (const t of this.truth.values()) if (!t.cleared) t.met = null;
    this.known.facade.clear();
    this.had.clear();
    this.facade = this.newNode('facade');
    this.home.pair();
    this.link.replaceFacade(this.facade);
    this.note(`new Facade paired, run ${this.facade.run}`);
  }

  unpair(): void {
    if (!this.paired) return;
    this.loseFacade();
    this.pairing++;
    this.home.unpair(); // without a peer everything counts as shared
    for (const t of this.truth.values()) if (t.atHome) t.met ??= this.clock;
    this.link.replaceFacade(this.facade);
    this.note('Facade unpaired and gone');
  }

  // --- Admin ---------------------------------------------------------------

  private grant(device: string, id: string, gives: boolean): void {
    const at = this.home.s.deviceAt.get(device)!;
    const g = { device, id, gives, at, reached: false, listed: false };
    this.grants.push(g);
    this.records.get(this.home.s.devices.get(device)!)!.push(g);
  }

  private addAtHome(device: string): void {
    this.home.addDevice(device);
    for (const id of this.home.s.paths.values()) this.grant(device, id, true);
  }

  addDevice(phone: Phone): void {
    if (this.home.s.devices.has(phone.device)) return;
    phone.device = this.freshId('d');
    phone.paths.clear();
    phone.wait = null;
    this.addAtHome(phone.device);
    this.note(`admin adds ${phone.device} for phone${phone.index}`);
  }

  removeDevice(phone: Phone): void {
    if (!this.home.s.devices.has(phone.device)) return;
    this.home.removeDevice(phone.device);
    this.removedDevices.add(phone.device);
    this.note(`admin removes ${phone.device}`);
  }

  switchAccess(phone: Phone, path: string): void {
    const done = this.home.switchAccess(phone.device, path);
    if (!done) return;
    this.grant(phone.device, done.id, done.gives);
    this.note(
      `admin ${done.gives ? 'gives' : 'takes'} ${phone.device} ${path}, ` +
        `version ${this.home.s.devices.get(phone.device)!.version}`,
    );
  }

  /** 6: unique by itself. The first calendar of a name keeps the plain name. */
  private newPath(wanted: string): string {
    const again = this.usedPaths.has(wanted) && this.mutation !== 25;
    this.usedPaths.add(wanted);
    return again ? `${wanted}-${this.freshId('')}` : wanted;
  }

  addCollection(wanted: string): void {
    if (this.home.s.paths.has(wanted)) return;
    const path = this.newPath(wanted);
    const id = this.freshId('c');
    this.note(`admin creates ${path} as ${id}`);
    this.home.addCollection(path, id, this.freshId('k'), ++this.serial);
    for (const d of this.home.s.devices.keys()) this.grant(d, id, true);
    this.acknowledge();
  }

  removeCollection(path: string): void {
    const id = this.home.s.paths.get(path);
    if (!id || this.home.s.paths.size < 2) return;
    this.given.set(id, 'removed by the admin');
    const had = [...this.home.s.devices.values()]
      .filter((d) => Object.values(d.access).includes(id));
    this.home.removeCollection(id);
    // Part of the removal may reach the Facade before Home is restored.
    for (const d of had) this.grant(d.device, id, false);
    this.note(`admin removes ${path} (${id})`);
  }

  replaceKey(path: string): void {
    if (!this.home.s.paths.has(path)) return;
    const root = this.freshId('k');
    this.home.replaceKey(path, root);
    this.note(`admin replaces the key of ${path} by ${root}`);
  }

  /** The Restore button: any version Home still has but does not show. */
  undo(index: number): void {
    const list: Revision[] = [];
    for (const [id, names] of this.home.s.held) {
      if (!this.home.view(id).props) continue;
      const { visible } = this.home.view(id);
      for (const revs of names.values()) {
        for (const r of revs) {
          if (r.kind !== 'item' || r.name === PROPS) continue;
          if (visible.get(r.name)?.rev !== r.rev) list.push(r);
        }
      }
    }
    if (list.length === 0) return;
    const r = list[index % list.length];
    this.note(`admin restores ${r.rev}`);
    this.home.restoreRevision(r, this.freshId('r'));
    this.acknowledge();
  }

  jump(days: number): void {
    this.clock += days * DAY;
    this.link.abandon(); // old messages stay under way
    this.note(`${days} days pass`);
  }

  /** The timer at Home. `days` is the setting; 0 is harsher than any. */
  clear(days: number): void {
    const before = seenByApps(this);
    this.home.clearConflicts(days);
    this.note(`conflicts older than ${days} days are cleared`);
    checkClearing(this, before);
  }

  /** Two phones at the two nodes change one event without the link. */
  private clash(a: number, b: number, c: number): void {
    const one = this.phones[a % 3];
    const two = this.phones[(a + 1 + b % 2) % 3];
    if (one.wait || two.wait) return;
    if (c % 4) this.setLink(false);
    one.at = 'home';
    two.at = 'facade';
    const path = PATHS[c % 2];
    const items = [...one.paths.get(path)?.items.keys() ?? []];
    const name = items.length > 0 ? items[b % items.length] : `n${b % 4}`;
    const uid = c % 5 === 0 ? `invite${b % 2}` : undefined;
    for (const phone of (a >> 4) % 2 ? [one, two] : [two, one]) {
      const other = c % 5 === 0 && phone === two ? `${name}z` : name;
      if ((a >> 6) % 7 === 0 && phone === two) this.erase(phone, path, other);
      else this.edit(phone, path, other, uid);
      this.sync(phone, path, { read: (a >> 5) % 2 === 0 });
      this.clock += 1000;
    }
  }

  /**
   * Somebody who took over the Facade writes a version that claims to replace
   * other events, at most all of that calendar, and loses at once.
   */
  forge(phone: Phone, path: string, index: number, most = Infinity): void {
    if (!this.paired) return;
    // Then Home learns of the forged one before it writes anything else. What it
    // has written before that is replaced, whatever the rule is.
    const atOnce = this.link.up && index % 3 === 0 && this.calm();
    const id = this.facade.access(phone.device, path);
    if (typeof id === 'number' || id === 'not in keyring') return;
    const names = [...this.facade.view(id).visible.keys()].sort();
    const [name] = names.splice(index % Math.max(1, names.length), 1);
    if (name === undefined) return;
    const others = names.slice(0, most);
    // What Home will write next. It must skip these, or nobody sees it.
    const { run, s } = this.home;
    const next = Array.from(
      { length: atOnce ? 1 + index % 16 : 0 },
      (_, i) => `${run}.${s.seq + 1 + i}`,
    );
    this.note(`forged at the Facade: ${path}/${name} over ${others}`);
    const overProps = (index >> 4) % 3 === 0;
    if (overProps) this.count('forged version that names the properties');
    if (this.facade.forge(phone.device, path, name, others, next, overProps)) {
      this.count('forged version that replaces other events');
    }
    if (next.length === 0) return;
    this.calm();
    this.count('forged version that names what Home writes next');
  }

  cleanUp(role: Role, early = false): void {
    if (role === 'facade' && !this.paired) return;
    const node = this.node(role);
    this.shortening = early;
    node.cleanUp(early);
    this.shortening = false;
    this.note(`${early ? 'early ' : ''}clean-up at ${role}`);
  }

  /** What an app refreshes: its calendars and those the node lists. */
  private pathsOf(phone: Phone, ...more: string[]): string[] {
    const record = this.node(phone.at).s.devices.get(phone.device);
    const listed = Object.keys(record?.access ?? {});
    return [...new Set([...phone.paths.keys(), ...listed, ...more])];
  }

  // --- Random steps --------------------------------------------------------

  run(steps: readonly Step[]): void {
    for (const step of steps) this.step(step);
    this.settle();
  }

  step({ op, a, b, c, t }: Step): void {
    this.clock += [0, 0, 1, 20, 1000, 4000][t % 6];
    if (t % 7 === 0) this.link.visit();
    const crashed: Role = a % 2 ? 'home' : 'facade';
    if (op !== 'crash') this.finishSplit();
    else if (crashed === 'home') this.facade.finishSplit();
    else this.home.finishSplit();
    const phone = this.phones[a % this.phones.length];
    const known = [...phone.paths.keys()];
    const path = known[(c >> 5) % Math.max(1, known.length)] ?? 'p0';
    const anyPath = PATHS[b % PATHS.length];
    const items = [...phone.paths.get(path)?.items.keys() ?? []];
    const name = `n${b % 4}`;
    const send = () => {
      const how = (c >> 2) % 6;
      if (how === 0) return; // stays local
      if (how === 1) this.sync(phone, path, { read: false });
      else if (how === 2 && t % 4 === 0) {
        this.sync(phone, path, { loseReply: true });
      } else this.sync(phone, path);
    };
    switch (op) {
      case 'edit':
        this.edit(
          phone,
          path,
          c % 4 && items.length ? items[b % items.length] : name,
        );
        send();
        break;
      case 'invalid':
        this.edit(phone, path, items.length ? items[b % items.length] : name);
        if (c % 4 === 0) this.setProps(phone, path, true);
        else this.sync(phone, path, { invalid: true });
        break;
      case 'invite': {
        const uid = `invite${b % 2}`;
        const have = [...phone.paths.get(path)?.items.values() ?? []];
        if (have.some((i) => i.uid === uid)) break;
        this.edit(phone, path, c % 3 ? `${name}x${a % 3}` : uid, uid);
        send();
        break;
      }
      case 'remove':
        if (items.length) this.erase(phone, path, items[b % items.length]);
        send();
        break;
      case 'move': {
        const to = known[(c >> 3) % Math.max(1, known.length)] ?? path;
        const item = items[b % Math.max(1, items.length)];
        if (item) this.move(phone, path, item, to, `m${c % 3}`);
        break;
      }
      case 'sync': {
        const all = this.pathsOf(phone, anyPath);
        if (c % 5 === 0) {
          this.sync(phone, path, { uploads: b % 2, read: false });
        } else for (const p of all) this.sync(phone, p);
        break;
      }
      case 'switch':
        this.stopWait(phone);
        phone.at = phone.at === 'home' ? 'facade' : 'home';
        this.note(`phone${phone.index} moves to ${phone.at}`);
        break;
      case 'link':
        this.setLink(!this.link.up);
        break;
      case 'deliver':
        this.deliver(a % 3 ? 0 : b);
        break;
      case 'burst':
        for (let i = 0; i < 2 + b % 40; i++) {
          if (this.link.stuck()) this.link.abandon();
          this.after();
          if (!this.link.queue.length) break;
          this.clock += t % 3 ? 0 : 5;
          this.deliver();
          this.finishSplit();
        }
        break;
      case 'repeat': {
        const e = this.link.queue[b % Math.max(1, this.link.queue.length)];
        if (e) this.link.queue.splice(c % this.link.queue.length, 0, e);
        break;
      }
      case 'drop':
        this.link.take(b);
        break;
      case 'timeout':
        this.note('Home gives up waiting');
        this.link.abandon();
        break;
      case 'crash':
        this.crash(crashed);
        break;
      case 'cut':
        this.cut(['all', 'merge', 'merge', 'resume'][b % 4], a, c, t);
        break;
      case 'backup':
        this.backup();
        break;
      case 'restore':
        this.restore(b);
        break;
      case 'replace':
        this.replaceFacade();
        break;
      case 'unpair':
        this.unpair();
        break;
      case 'addDevice':
        this.addDevice(phone);
        break;
      case 'removeDevice':
        this.removeDevice(phone);
        break;
      case 'access':
        this.switchAccess(phone, anyPath);
        break;
      case 'addCollection':
        this.addCollection(anyPath);
        break;
      case 'removeCollection':
        this.removeCollection(anyPath);
        break;
      case 'key':
        this.replaceKey(anyPath);
        break;
      case 'props':
        this.setProps(phone, path);
        break;
      case 'undo':
        this.undo(b);
        break;
      case 'space':
        this.cleanUp('facade', true);
        break;
      case 'jump':
        this.jump([91, 100, 181, 200][b % 4]);
        if (c % 3) this.cleanUp('home');
        if (c % 4) this.cleanUp('facade');
        if (this.config.clears && c % 5) this.clear(30);
        break;
      case 'clear':
        this.clear([0, 0, 30][c % 3]);
        break;
      case 'exchange':
        this.exchange();
        break;
      case 'clash':
        this.clash(a, b, c);
        break;
      case 'forge':
        this.forge(phone, path, b, c % 3 ? Infinity : 1);
        break;
      case 'cleanup':
        this.cleanUp(a % 2 ? 'home' : 'facade');
        break;
    }
    this.after();
  }

  /** Runs up to a point in a full exchange and breaks it off there. */
  private cut(phase: string, a: number, c: number, t: number): void {
    this.setLink(true);
    this.link.visit();
    for (let i = 0; i < 40 && this.link.phase !== phase; i++) {
      if (this.link.stuck()) this.link.abandon();
      this.after();
      if (this.link.queue.length === 0) break;
      this.deliver();
      this.finishSplit();
    }
    const more = this.link.phase === phase ? a % 4 : 0;
    for (let i = 0; i < more; i++) {
      this.deliver();
      this.finishSplit();
    }
    this.after();
    if (c % 3 === 0) {
      const phone = this.phones[(c >> 2) % this.phones.length];
      for (const path of this.pathsOf(phone)) this.sync(phone, path);
    }
    if (c % 5 === 0) this.switchAccess(this.phones[c % 3], PATHS[t % 2]);
    if (c % 7 === 0) this.backup();
    const how = (t >> 3) % 7;
    if (how === 0) this.crash('home');
    else if (how === 1) this.crash('facade');
    else if (how <= 3) this.restore(a >> 2);
    else if (how === 4) this.link.take(0);
    else if (how === 5) this.link.abandon();
    else this.setLink(false);
  }

  // --- The end of a run ----------------------------------------------------

  /** Everything is delivered, every phone syncs twice, then the checks. */
  settle(): void {
    this.finishSplit();
    this.note('--- settle');
    if (!this.paired) {
      if (this.config.seed % 2) this.replaceFacade();
      else for (const p of this.phones) p.at = 'home';
    }
    this.setLink(true);
    let ok = this.calm();
    for (let round = 0; round < 2 && ok; round++) {
      for (const phone of this.phones) {
        for (const path of this.pathsOf(phone, ...PATHS)) {
          this.syncPatiently(phone, path);
          this.after();
        }
      }
      ok = this.calm();
    }
    if (!ok) {
      this.fail('5-link', 'the exchange never comes to rest');
      return;
    }
    checkSettled(this);
  }

  /** Retries like an app does after 503, with the link working. */
  private syncPatiently(phone: Phone, path: string): void {
    for (let tries = 1; tries <= 5; tries++) {
      const { answers } = phone;
      this.sync(phone, path);
      this.calm();
      this.after();
      if (phone.answers > answers) return;
      const isAsking = this.config.visits && phone.at === 'facade' &&
        this.paired && typeof this.node('facade').access(phone.device, path) !==
          'number';
      if (!phone.wait && !isAsking) return;
      this.count('read refused with a working link');
      const id = this.node(phone.at).access(phone.device, path);
      if (isAsking && id === 'not in keyring') phone.at = 'home'; // Only Home can say that it is no more.
      this.clock += 65_000;
      this.after();
    }
    this.fail('5-read', `phone${phone.index} never gets ${path}`);
    this.stopWait(phone);
  }
}

function describeCondition(when: Condition): string {
  if (when.noneMatch) return 'if new';
  if (!when.match) return 'no condition';
  return `if ${when.match}~[${(when.marks ?? []).join(' ')}]`;
}
