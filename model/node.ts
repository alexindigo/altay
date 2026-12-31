// One node, Home or Facade: runs, log, revisions, positions, devices, requests of
// apps, import and clean-up. Every public method is one transaction. Numbers in
// comments are sections of the Home-Facade API.

import {
  type Choice,
  choose,
  chooseProps,
  type CollectionView,
  type Cut,
  type Kind,
  marksFor,
  MAX_MARKS,
  type Mutation,
  type Position,
  type Revision,
  runOf,
  seqOf,
  view,
} from './choose.ts';

export const DAY = 86_400_000;
export const KEEP = 180 * DAY; // rows 3 and 4 of 7.4
export const PROPS = '@props';
export type Role = 'home' | 'facade';

export interface Run {
  readonly run: string;
  readonly first: number;
  readonly last: number;
}

export interface DeviceRecord {
  readonly device: string;
  readonly version: number;
  readonly access: Readonly<Record<string, string>>; // path -> storage id
  readonly seals: Readonly<Record<string, readonly string[]>>; // id -> key IDs
}

export type OtherEntry =
  | { readonly type: 'started' }
  | { readonly type: 'merged' }
  | {
    readonly type: 'key-ready';
    readonly collection: string;
    readonly key: string;
  }
  | { readonly type: 'device'; readonly record: DeviceRecord }
  | { readonly type: 'device-removed'; readonly device: string }
  | { readonly type: 'collection-removed'; readonly id: string }
  | {
    readonly type: 'rejected';
    readonly rev: Position;
    readonly collection: string;
  }
  | ({ readonly type: 'cleared' } & Cleared)
  | { readonly type: 'refused'; readonly edit: number };

/** What is left of a conflict that was deleted (7.5). */
export interface Cleared {
  readonly collection: string;
  readonly rev: Position;
  /** What it replaced, and what those replaced that went with it. */
  readonly replaces: readonly Position[];
}

export type Entry =
  & { readonly at: Position }
  & ({ readonly type: 'revision'; readonly revision: Revision } | OtherEntry);

export interface Page {
  readonly entries: readonly Entry[];
  readonly through: Cut;
  readonly head: Cut;
}

/** What `hello` carries (8.4). */
export interface State {
  readonly head: Cut;
  readonly processed: Cut;
  readonly confirmed: Cut;
  readonly runs: readonly Run[];
  readonly peerRuns: readonly Run[];
}

export interface AllPage {
  readonly devices: readonly DeviceRecord[];
  readonly removedDevices: readonly string[];
  readonly removedCollections: readonly string[];
  readonly cleared: readonly Cleared[];
  readonly refusedEdits: readonly number[];
  readonly revisions: readonly Revision[];
  readonly next: string | null;
}

export interface MergePage {
  readonly home: Cut; // H
  readonly entries: readonly OtherEntry[];
  readonly rejected: readonly Refused[];
  readonly revisions: readonly Revision[];
}

/** A revision Home could not verify (9). */
export interface Refused {
  readonly rev: Position;
  readonly collection: string;
}

/** Section 11.1. */
export interface Token {
  readonly id: string;
  readonly view: string;
  readonly pos: number;
  readonly home: Cut;
  readonly facade: Cut;
}

export interface Condition {
  readonly match?: Position;
  readonly marks?: readonly Position[]; // the rest of that ETag
  readonly noneMatch?: boolean;
}

export interface Reply {
  readonly status: 200 | 401 | 404 | 409 | 412 | 503;
  readonly rev?: Position;
}

/** The world watches what is created and stored. No rule depends on it. */
export interface Hooks {
  created(node: Node, r: Revision, base: readonly Position[]): void;
  stored(node: Node, r: Revision): void;
  viewName(): string;
  /** Home wrote a device record, based on these. Or a node took one over. */
  recordMade(record: DeviceRecord, bases: readonly DeviceRecord[]): void;
  recordStored(node: Node, record: DeviceRecord): void;
  /** Clean-up removed a revision. */
  removed(node: Node, rev: Position): void;
  /** 10.1 case 4: this access is not given; the web UI lists it. */
  listed(device: string, id: string): void;
  /** Home decided that this conflict is deleted; `winner` beats it. */
  conflictCleared(r: Revision, winner: Position): void;
  /** This node now knows that it is deleted, at the end of a transaction. */
  clearedAt(node: Node, rev: Position): void;
  /** Home ignores this mark of the Facade, and tells the admin. */
  falseMark(rev: Position): void;
  /** Only in runs that keep refused edits: a number for this one. */
  refusedEdit(node: Node): number | null;
}

interface Dav {
  readonly changed: ReadonlyMap<string, number>; // name -> pos
  readonly home: Cut;
  readonly facade: Cut;
}

interface Root {
  readonly path: string;
  readonly seals: readonly string[];
}

const NO_DAV: Dav = { changed: new Map(), home: null, facade: null };
const NO_VIEW: CollectionView = {
  props: null,
  visible: new Map(),
  hidden: [],
};

/** What is on disk. A backup is a clone of it. */
export class Store {
  seq = 0;
  pos = 0;
  /** Per collection: an object that older tokens know is gone (11.1). */
  floors = new Map<string, number>();
  head: Cut = null;
  runs: Run[] = [];
  log: Entry[] = [];
  pruned = 0; // entries up to here are gone
  held = new Map<string, Map<string, readonly Revision[]>>();
  shared = new Map<Position, number>(); // since when (7.4)
  archive = new Map<Position, Revision>(); // history of removed collections
  quarantine = new Map<Position, Revision>();
  processed: Cut = null;
  confirmed: Cut = null;
  peerTable: readonly Run[] = [];
  peerSeen = new Map<string, number>(); // run -> highest seq processed
  devices = new Map<string, DeviceRecord>();
  deviceAt = new Map<string, Position>(); // Home: where the record was logged
  removedDevices = new Set<string>();
  removedCollections = new Set<string>();
  rejected = new Set<Position>(); // Facade: removed for good
  ready = new Set<string>(); // keys with a `key-ready`
  roots = new Map<string, Root>(); // Home only, forever
  refused: Refused[] = []; // Home: not yet reported in an answered call
  /** Per collection: conflicts that were deleted, forever. */
  cleared = new Map<string, ReadonlyMap<Position, readonly Position[]>>();
  /** Per collection: since when a cleared one replaces what it names (7.4). */
  named = new Map<string, ReadonlyMap<Position, number>>();
  /** Home: since when a revision loses (the days of the setting). */
  losing = new Map<Position, number>();
  /** Refused edits with the time they came; on the Facade until confirmed. */
  refusedEdits = new Map<number, number>();
  peerRunsSeen = new Set<string>();
  caughtUpAt = -1; // 7.4 row 4: when the last finished catching up began
  /** Home: collections it knew when it noticed this rollback (10.1, case 3). */
  knewBefore: { processed: Cut; ids: Set<string> } | null = null;
  /** Home: the Facade's cuts when 10.1 was decided. */
  decision: { processed: Cut } | null = null;
  /** Home: `merged` is logged, the answer to `resume` has not arrived (8.5). */
  waiting: { merged: Cut; facade: Cut; sent: readonly Position[] } | null =
    null;
  paths = new Map<string, string>(); // Home only: path -> id
  views = new Map<string, CollectionView>();
  dav = new Map<string, Dav>();
  filled = false;
  paired = true;

  clone(): Store {
    const s = new Store();
    Object.assign(s, this);
    s.runs = [...this.runs];
    s.floors = new Map(this.floors);
    s.log = [...this.log];
    s.held = new Map();
    for (const [id, names] of this.held) s.held.set(id, new Map(names));
    s.shared = new Map(this.shared);
    s.archive = new Map(this.archive);
    s.quarantine = new Map(this.quarantine);
    s.refused = [...this.refused];
    s.cleared = new Map(this.cleared);
    s.named = new Map(this.named);
    s.losing = new Map(this.losing);
    s.refusedEdits = new Map(this.refusedEdits);
    s.peerRunsSeen = new Set(this.peerRunsSeen);
    s.peerSeen = new Map(this.peerSeen);
    s.devices = new Map(this.devices);
    s.deviceAt = new Map(this.deviceAt);
    s.removedDevices = new Set(this.removedDevices);
    s.removedCollections = new Set(this.removedCollections);
    s.rejected = new Set(this.rejected);
    s.roots = new Map(this.roots);
    s.ready = new Set(this.ready);
    s.paths = new Map(this.paths);
    s.views = new Map(this.views);
    s.dav = new Map(this.dav);
    return s;
  }
}

export function runsContain(runs: readonly Run[], cut: Cut): boolean {
  if (cut === null) return true;
  const run = runOf(cut);
  const seq = seqOf(cut);
  return runs.some((r) => r.run === run && r.first <= seq && seq <= r.last);
}

/** 8.4: was the node with state `mine` rolled back, judged by `theirs`? */
export function rolledBack(mine: State, theirs: State): boolean {
  return !runsContain(mine.runs, theirs.processed) ||
    seqOf(mine.processed) < seqOf(theirs.confirmed);
}

export class Node {
  s = new Store();
  // In memory only:
  viewId = ''; // section 3: only for sync tokens
  wantsCatchUp = false; // 7.4 row 4: a clean-up waits for it
  private split: (() => void) | null = null; // mutation 6 only
  private touched = new Map<string, Set<string>>(); // id -> names concerned
  private sealFor: readonly string[] = []; // keys of the current request
  /** Not a Facade that somebody took over: it can write at any position. */
  skips = true;
  private marks = new Map<string, Set<Position>>(); // cache per collection
  private news: Position[] = []; // cleared ones that this transaction brought

  constructor(
    readonly role: Role,
    public run: string,
    readonly clock: () => number,
    readonly hooks: Hooks,
    readonly mutation: Mutation = 0,
  ) {
    this.newView();
    this.s.filled = role === 'home';
    this.start();
  }

  get peer(): Role {
    return this.role === 'home' ? 'facade' : 'home';
  }

  // --- Section 3: positions and runs ---------------------------------------

  /** A new process: a new run, and everything in memory is gone. */
  restart(run: string, store: Store = this.s): void {
    this.s = store;
    this.run = run;
    this.newView();
    this.wantsCatchUp = false;
    this.split = null;
    this.touched.clear();
    this.marks.clear();
    this.cleanedNames.clear();
    this.start();
  }

  /** Section 3: tokens given out before are no longer accepted. */
  private newView(): void {
    this.viewId = this.hooks.viewName();
  }

  private start(): void {
    if (this.mutation !== 11) this.logOther({ type: 'started' });
  }

  state(): State {
    const { head, processed, confirmed, runs, peerTable } = this.s;
    return {
      head,
      processed,
      confirmed,
      runs: [...runs],
      peerRuns: peerTable,
    };
  }

  contains(cut: Cut): boolean {
    return runsContain(this.s.runs, cut);
  }

  peerProcessed(cut: Cut): boolean {
    return cut === null || (this.s.peerSeen.get(runOf(cut)) ?? 0) >= seqOf(cut);
  }

  private currentRun(): Run {
    const s = this.s;
    const last = s.runs[s.runs.length - 1];
    if (last && last.run === this.run) return last;
    const run = {
      run: this.run,
      first: s.seq + 1,
      last: s.seq,
    };
    s.runs.push(run);
    return run;
  }

  private allocate(): Position {
    const s = this.s;
    const run = this.currentRun();
    s.seq++;
    s.runs[s.runs.length - 1] = { ...run, last: s.seq };
    s.head = `${this.run}.${s.seq}`;
    return s.head;
  }

  /**
   * What the versions named that this node has cleaned up since its run began.
   * The peer can still have them. Nobody can have named a run before it began.
   */
  private readonly cleanedNames = new Set<Position>();

  /**
   * 7.1: a new revision gets no position that something in its collection names
   * already, or it would count as replaced. A forged one can name those that a
   * node will use later. The steps become longer, as it can name very many.
   */
  private skipNamed(id: string): void {
    if (!this.skips || this.mutation === 76) return;
    const marks = this.marksIn(id);
    const isNamed = (rev: Position) =>
      marks.has(rev) || this.cleanedNames.has(rev);
    for (let step = 1; isNamed(`${this.run}.${this.s.seq + 1}`); step *= 2) {
      this.s.seq += step;
    }
  }

  private nextPos(): number {
    return ++this.s.pos;
  }

  private logOther(entry: OtherEntry): Position {
    const at = this.allocate();
    if (this.s.paired) this.s.log.push({ at, ...entry });
    return at;
  }

  // --- Held revisions ------------------------------------------------------

  revisions(id: string, name: string): readonly Revision[] {
    return this.s.held.get(id)?.get(name) ?? [];
  }

  private concern(id: string, name: string): void {
    const names = this.touched.get(id);
    if (names) names.add(name);
    else this.touched.set(id, new Set([name]));
  }

  /** Clean-up concerns no name; `pos` only grows if something shows. */
  private recheck(id: string): void {
    if (!this.touched.has(id)) this.touched.set(id, new Set());
  }

  private setRevisions(
    id: string,
    name: string,
    list: readonly Revision[],
  ): void {
    let names = this.s.held.get(id);
    if (!names) this.s.held.set(id, names = new Map());
    if (list.length > 0) names.set(name, list);
    else names.delete(name);
    this.marks.delete(id);
    this.concern(id, name);
  }

  /** 7.2: every mark in the `replaces` of a held revision. */
  private marksIn(id: string): ReadonlySet<Position> {
    let marks = this.marks.get(id);
    if (!marks) {
      this.marks.set(id, marks = new Set());
      for (const list of this.s.held.get(id)?.values() ?? []) {
        for (const r of list) for (const p of r.replaces) marks.add(p);
      }
      for (const p of this.clearedMarks(id)) marks.add(p);
    }
    return marks;
  }

  /** 7.5: a cleared revision and what it replaced stay replaced. */
  private clearedMarks(id: string): ReadonlySet<Position> {
    const marks = new Set<Position>();
    if (this.mutation === 50 || this.mutation === 51) return marks;
    for (const [rev, replaces] of this.s.cleared.get(id) ?? []) {
      marks.add(rev);
      if (this.mutation === 52) continue;
      for (const p of replaces) marks.add(p);
    }
    return marks;
  }

  /** `marksIn`, or only those of one object for mutation 27. */
  private marksAt(id: string, name: string): ReadonlySet<Position> {
    if (this.mutation !== 27) return this.marksIn(id);
    return new Set(this.revisions(id, name).flatMap((r) => r.replaces));
  }

  choice(id: string, name: string): Choice {
    if (name === PROPS && this.mutation !== 78) {
      const cleared = new Set(this.clearedMarks(id));
      return chooseProps(this.revisions(id, name), cleared, this.mutation);
    }
    return choose(
      this.revisions(id, name),
      this.marksAt(id, name),
      this.mutation,
    );
  }

  view(id: string): CollectionView {
    return this.s.views.get(id) ?? NO_VIEW;
  }

  dav(id: string): Dav {
    return this.s.dav.get(id) ?? NO_DAV;
  }

  /**
   * Recomputes the touched collections. `pos` grows for every name concerned
   * and for every other name whose visible state changed with it.
   */
  private refresh(): void {
    for (const id of [...this.touched.keys()]) this.sweep(id);
    for (const [id, concerned] of this.touched) {
      const shown: Revision[] = [];
      const losers: Revision[] = [];
      for (const name of this.s.held.get(id)?.keys() ?? []) {
        const c = this.choice(id, name);
        if (c.shown) shown.push(c.shown);
        losers.push(...c.candidates.filter((r) => r !== c.shown));
      }
      const before = this.view(id);
      const after = view(shown, this.mutation);
      this.s.views.set(id, after);
      if (this.role === 'home') {
        this.noteLosers(id, [...losers, ...after.hidden]);
      }
      const names = new Set(concerned);
      for (const [name, r] of after.visible) {
        if (before.visible.get(name)?.rev !== r.rev) names.add(name);
      }
      for (const name of before.visible.keys()) {
        if (!after.visible.has(name)) names.add(name);
      }
      if (names.size === 0) continue;
      const dav = this.dav(id);
      const changed = new Map(dav.changed);
      for (const name of names) changed.set(name, this.nextPos());
      this.s.dav.set(id, { ...dav, changed });
    }
    this.touched.clear();
    for (const rev of this.news.splice(0)) this.hooks.clearedAt(this, rev);
  }

  /** The days count from when a revision began to lose, not from its age. */
  private noteLosers(id: string, losers: readonly Revision[]): void {
    const { losing } = this.s;
    const now = new Set(losers.map((r) => r.rev));
    for (const list of this.s.held.get(id)?.values() ?? []) {
      for (const r of list) if (!now.has(r.rev)) losing.delete(r.rev);
    }
    for (const rev of now) {
      if (!losing.has(rev)) losing.set(rev, this.clock());
    }
  }

  private setLatest(id: string, log: Role, at: Cut): void {
    this.s.dav.set(id, { ...this.dav(id), [log]: at });
  }

  // --- Section 6 and 11: requests of apps ----------------------------------

  /** 404 with `path not in the keyring` is told apart, because of 11.3. */
  access(
    device: string,
    path: string,
  ): string | 401 | 404 | 503 | 'not in keyring' {
    if (!this.s.filled) return 503;
    const record = this.s.devices.get(device);
    if (!record) return 401;
    const id = record.access[path];
    if (!id) return 'not in keyring';
    // Nobody has removed it, so an app must not hear that it is gone.
    if (!this.view(id).props) {
      return this.s.removedCollections.has(id) ? 404 : 503;
    }
    this.sealFor = this.role === 'home'
      ? this.s.roots.get(id)!.seals
      : record.seals[id];
    return id;
  }

  private open(
    device: string,
    path: string,
  ): { id: string } | { status: 401 | 404 | 503 } {
    const id = this.access(device, path);
    if (id === 'not in keyring') return { status: 404 };
    return typeof id === 'number' ? { status: id } : { id };
  }

  /** Can this device read the revision here (5.1, 6)? */
  opens(device: string, r: Revision): boolean {
    const seals = this.role === 'home'
      ? this.s.roots.get(r.collection)?.seals
      : this.s.devices.get(device)?.seals[r.collection];
    return seals?.includes(r.key) ?? false;
  }

  /** 6: the newest key that every device has; the first one is always ready. */
  private sealingKey(): string {
    const seals = this.sealFor;
    if (this.mutation === 20) return seals[seals.length - 1];
    for (let i = seals.length - 1; i > 0; i--) {
      if (this.s.ready.has(seals[i])) return seals[i];
    }
    return seals[0];
  }

  /** Row 2 of 11.2. */
  hasSeen(id: string, name: string, rev: Position): boolean {
    const forgotten = this.mutation === 57 && this.clearedMarks(id).has(rev);
    return this.revisions(id, name).some((r) => r.rev === rev) ||
      this.marksIn(id).has(rev) && !forgotten || this.contains(rev) ||
      this.peerProcessed(rev);
  }

  private judge(
    id: string,
    name: string,
    when: Condition,
  ): 'shown' | 'unknown' | 'failed' {
    const shown = this.view(id).visible.get(name);
    if (when.noneMatch && shown) return 'failed';
    if (when.match === undefined || shown?.rev === when.match) return 'shown';
    return this.hasSeen(id, name, when.match) ? 'failed' : 'unknown';
  }

  put(
    device: string,
    path: string,
    name: string,
    item: { uid: string | null; body: number; invalid?: boolean },
    when: Condition,
  ): Reply {
    const to = this.open(device, path);
    if ('status' in to) return to;
    const { id } = to;
    const verdict = this.judge(id, name, when);
    if (verdict === 'failed') {
      this.keepRefused();
      return { status: 412 };
    }
    const visible = this.view(id).visible;
    const shown = visible.get(name);
    if (verdict === 'shown') {
      if (shown && shown.uidTag !== item.uid) return { status: 409 };
      if (this.uidTaken(id, name, item.uid)) return { status: 409 };
    }
    const how = verdict === 'unknown'
      ? this.basedOn(id, name, when)
      : this.onShown(id, name);
    const invalid = item.invalid ?? false;
    const rev = this.create(
      {
        collection: id,
        name,
        kind: 'item',
        uidTag: item.uid,
        ...{
          body: item.body,
          invalid,
        },
      },
      how,
    );
    this.refresh();
    return { status: 200, rev };
  }

  /** A refused edit is not a candidate, and in no `replaces`. */
  private keepRefused(): void {
    const edit = this.hooks.refusedEdit(this);
    if (edit === null) return;
    this.s.refusedEdits.set(edit, this.clock());
    if (this.role === 'facade') this.logOther({ type: 'refused', edit });
  }

  private uidTaken(id: string, name: string, uid: string | null): boolean {
    if (uid === null) return false;
    for (const other of this.view(id).visible.values()) {
      if (other.name !== name && other.uidTag === uid) return true;
    }
    return false;
  }

  remove(device: string, path: string, name: string, when: Condition): Reply {
    const to = this.open(device, path);
    if ('status' in to) return to;
    const { id } = to;
    const verdict = this.judge(id, name, when);
    if (verdict === 'failed') return { status: 412 };
    if (verdict === 'shown' && !this.view(id).visible.has(name)) {
      return { status: 404 };
    }
    const how = verdict === 'unknown'
      ? this.basedOn(id, name, when)
      : this.onShown(id, name);
    const rev = this.create(deletion(id, name), how);
    this.refresh();
    return { status: 200, rev };
  }

  setProps(
    device: string,
    path: string,
    body: number,
    invalid = false,
  ): Reply {
    const to = this.open(device, path);
    if ('status' in to) return to;
    const rev = this.create({
      collection: to.id,
      name: PROPS,
      kind: 'props',
      uidTag: null,
      body,
      invalid,
    }, this.onShown(to.id, PROPS));
    this.refresh();
    return { status: 200, rev };
  }

  move(
    device: string,
    from: { path: string; name: string; etag: Position },
    to: { path: string; name: string },
  ): Reply {
    const source = this.open(device, from.path);
    if ('status' in source) return source;
    const sourceSeals = this.sealFor;
    const target = this.open(device, to.path);
    if ('status' in target) return target;
    const targetSeals = this.sealFor;
    const item = this.view(source.id).visible.get(from.name);
    if (!item || item.rev !== from.etag) return { status: 412 };
    const there = this.view(target.id).visible;
    if (there.has(to.name)) return { status: 412 };
    for (const other of there.values()) {
      if (other.uidTag !== null && other.uidTag === item.uidTag) {
        if (other.rev !== item.rev) return { status: 409 };
      }
    }
    const moved = {
      collection: target.id,
      name: to.name,
      kind: 'item',
      uidTag: item.uidTag,
      body: item.body,
      invalid: false,
    } as const;
    const gone = deletion(source.id, from.name);
    let rev: Position;
    if (source.id === target.id) {
      // 7.1: a rename. The item also replaces what the old name replaces.
      const old = this.onShown(source.id, from.name);
      const there = this.onShown(target.id, to.name);
      this.create(gone, old);
      rev = this.create(moved, {
        replaces: [...new Set([...there.replaces, ...old.replaces])]
          .slice(0, MAX_MARKS),
        base: [...there.base, ...old.base],
      });
    } else {
      this.sealFor = targetSeals;
      rev = this.create(moved, this.onShown(target.id, to.name));
      this.sealFor = sourceSeals;
      this.create(gone, this.onShown(source.id, from.name));
    }
    this.refresh();
    return { status: 200, rev };
  }

  /** The Facade was taken over: a version of any kind that names what it likes. */
  forgeAny(id: string, kind: Kind, replaces: readonly Position[]): Position {
    const name = kind === 'props' ? PROPS : 'forged';
    const rev = this.create(
      { collection: id, name, kind, uidTag: null, body: 0, invalid: false },
      { replaces, base: [] },
      0,
    );
    this.refresh();
    return rev;
  }

  /**
   * What somebody who took over the Facade can write: a version that claims to
   * replace all that is shown under these other names, and `more`, and loses.
   */
  forge(
    device: string,
    path: string,
    name: string,
    others: readonly string[],
    more: readonly Position[] = [], // also those that do not exist yet
    overProps = false, // it names the properties too
  ): Position | null {
    const to = this.open(device, path);
    if ('status' in to) return null;
    const { visible, props } = this.view(to.id);
    const over = [
      ...overProps ? [props!] : [],
      ...others.map((n) => visible.get(n)!),
    ];
    const { uidTag } = visible.get(name)!;
    const rev = this.create(
      {
        collection: to.id,
        name,
        kind: 'item',
        uidTag,
        body: 0,
        invalid: false,
      },
      {
        replaces: [...marksFor(over), ...more].slice(0, MAX_MARKS),
        base: over.map((r) => r.rev),
      },
      0,
    );
    this.refresh();
    return rev;
  }

  /** The Restore button, for a conflict or a version in history (7.4). */
  restoreRevision(r: Revision, freshName: string): Position {
    const id = r.collection;
    this.sealFor = this.s.roots.get(id)!.seals;
    const visible = this.view(id).visible;
    let name = r.name;
    const live = [...visible.values()].find((v) =>
      r.uidTag !== null && v.uidTag === r.uidTag
    );
    if (live) name = live.name;
    else if (visible.has(name) && visible.get(name)!.uidTag !== r.uidTag) {
      name = freshName;
    }
    const rev = this.create({
      collection: id,
      name,
      kind: r.kind,
      uidTag: r.uidTag,
      body: r.body,
      invalid: false,
    }, this.onShown(id, name));
    this.refresh();
    return rev;
  }

  /**
   * 7.1 row 1: what the node holds of this object and, for a visible item, of
   * those it hides (7.3); and everything those replace.
   */
  private onShown(id: string, name: string): Basis {
    const visible = this.view(id).visible.get(name);
    let names = [name];
    if (visible && visible.uidTag !== null) {
      for (const h of this.view(id).hidden) {
        if (h.uidTag === visible.uidTag) names.push(h.name);
      }
    }
    if (this.mutation === 1) {
      const shown = this.choice(id, name).shown;
      return {
        replaces: marksFor(shown ? [shown] : []),
        base: names.flatMap((n) => this.revisions(id, n).map((r) => r.rev)),
      };
    }
    const base = names.flatMap((n) => this.revisions(id, n).map((r) => r.rev));
    if (this.mutation === 5) names = [name];
    const direct = names.flatMap((n) => this.choice(id, n).candidates);
    const rest = names.flatMap((n) => this.revisions(id, n))
      .filter((r) => !direct.includes(r)).reverse();
    const all = new Set([...marksFor(direct), ...marksFor(rest)]);
    return {
      replaces: [...all].slice(0, MAX_MARKS),
      base,
    };
  }

  /** 7.1 row 2: a version this node does not have; its ETag tells the rest. */
  private basedOn(id: string, name: string, when: Condition): Basis {
    const base = [when.match!];
    const marks = this.mutation === 26 ? [] : when.marks ?? [];
    const more = this.mutation === 2 ? this.onShown(id, name).replaces : [];
    const all = new Set([...base, ...marks, ...more]);
    return { replaces: [...all].slice(0, MAX_MARKS), base };
  }

  private create(
    what: Pick<
      Revision,
      'collection' | 'name' | 'kind' | 'uidTag' | 'body' | 'invalid'
    >,
    how: Basis,
    time = this.clock(),
  ): Position {
    const s = this.s;
    const { collection, name } = what;
    const list = this.revisions(collection, name);
    this.skipNamed(collection);
    const rev = this.allocate();
    const r: Revision = {
      ...what,
      rev,
      key: this.sealingKey(),
      replaces: how.replaces,
      time,
    };
    if (s.paired) {
      s.log.push({ at: rev, type: 'revision', revision: r });
    } else {
      s.shared.set(rev, this.clock());
    }
    this.setRevisions(collection, name, [...list, r]);
    this.setLatest(collection, this.role, rev);
    this.hooks.created(this, r, how.base);
    return rev;
  }

  // --- Section 11: tokens --------------------------------------------------

  token(id: string): Token {
    const { home, facade, changed } = this.dav(id);
    let pos = this.s.floors.get(id) ?? 0; // 11.1
    for (const p of changed.values()) pos = Math.max(pos, p);
    return { id, view: this.viewId, pos, home, facade };
  }

  /** 11.3: has this node processed everything the token contains? */
  covers(token: Token): boolean {
    const own = this.role === 'home' ? token.home : token.facade;
    const other = this.role === 'home' ? token.facade : token.home;
    return this.contains(own) && this.peerProcessed(other);
  }

  /** Changed names since an own token, or null for `valid-sync-token`. */
  changes(id: string, token: Token): string[] | null {
    if (token.id !== id) return null;
    if (token.view !== this.viewId && this.mutation !== 24) return null;
    const floor = this.s.floors.get(id) ?? 0;
    if (token.pos < floor && this.mutation !== 29) return null;
    const names: string[] = [];
    for (const [name, pos] of this.dav(id).changed) {
      if (pos > token.pos) names.push(name);
    }
    return names;
  }

  // --- Section 6: what only Home does --------------------------------------

  private setDevice(
    device: string,
    version: number,
    access: Readonly<Record<string, string>>,
    theirs: readonly DeviceRecord[] = [], // 10.1: also based on these
  ): Position {
    const seals: Record<string, readonly string[]> = {};
    for (const id of Object.values(access)) {
      seals[id] = this.s.roots.get(id)!.seals;
    }
    const record = { device, version, access, seals };
    const old = this.s.devices.get(device);
    this.hooks.recordMade(record, old ? [old, ...theirs] : theirs);
    this.s.devices.set(device, record);
    const at = this.logOther({ type: 'device', record });
    this.s.deviceAt.set(device, at);
    return at;
  }

  addDevice(device: string): Position {
    return this.setDevice(device, 1, Object.fromEntries(this.s.paths));
  }

  /** Gives or takes access to one path. */
  switchAccess(
    device: string,
    path: string,
  ): { at: Position; id: string; gives: boolean } | null {
    const old = this.s.devices.get(device);
    const id = this.s.paths.get(path);
    if (!old || !id) return null;
    const access = { ...old.access };
    const gives = access[path] !== id;
    if (gives) access[path] = id;
    else delete access[path];
    const at = this.setDevice(device, old.version + 1, access);
    return { at, id, gives };
  }

  removeDevice(device: string): void {
    this.forgetDevice(device);
    this.logOther({ type: 'device-removed', device });
  }

  private forgetDevice(device: string): void {
    this.s.devices.delete(device);
    if (this.mutation !== 8) this.s.removedDevices.add(device);
  }

  addCollection(path: string, id: string, root: string, body: number): void {
    this.s.roots.set(id, { path, seals: [root] });
    this.s.paths.set(path, id);
    this.sealFor = [root];
    this.create({
      collection: id,
      name: PROPS,
      kind: 'props',
      uidTag: null,
      body,
      invalid: false,
    }, { replaces: [], base: [] });
    for (const d of [...this.s.devices.values()]) {
      this.setDevice(d.device, d.version + 1, { ...d.access, [path]: id });
    }
    this.refresh();
  }

  /** Replacing a key adds a generation; nothing is copied. */
  replaceKey(path: string, root: string): void {
    const id = this.s.paths.get(path);
    if (!id) return;
    const old = this.s.roots.get(id)!;
    this.s.roots.set(id, { ...old, seals: [...old.seals, root] });
    for (const d of [...this.s.devices.values()]) {
      if (d.access[path] === id) {
        this.setDevice(d.device, d.version + 1, d.access);
      }
    }
    this.s.ready.add(root);
    this.logOther({ type: 'key-ready', collection: id, key: root });
  }

  /** 8.3: `collection-removed` goes before the new records. */
  removeCollection(id: string): void {
    this.logOther({ type: 'collection-removed', id });
    this.forgetCollection(id);
    this.dropRemoved();
  }

  /** 8.3: new records for every device that still has a removed collection. */
  private dropRemoved(): void {
    const s = this.s;
    for (const d of [...s.devices.values()]) {
      const all = Object.entries(d.access);
      const rest = all.filter(([, id]) => !s.removedCollections.has(id));
      if (rest.length === all.length) continue;
      this.setDevice(d.device, d.version + 1, Object.fromEntries(rest));
    }
  }

  private forgetCollection(id: string): void {
    const s = this.s;
    s.removedCollections.add(id);
    for (const list of s.held.get(id)?.values() ?? []) {
      for (const r of list) {
        s.shared.delete(r.rev);
        if (this.role === 'home') s.archive.set(r.rev, r);
      }
    }
    s.held.delete(id);
    s.cleared.delete(id);
    s.named.delete(id);
    this.marks.delete(id);
    s.views.delete(id);
    this.touched.delete(id);
    for (const [path, v] of s.paths) if (v === id) s.paths.delete(path);
  }

  pair(): void {
    this.withoutPeer();
    this.s.paired = true;
    this.newView();
    this.s.shared.clear(); // this peer has confirmed nothing yet
    this.s.caughtUpAt = -1;
  }

  unpair(): void {
    this.withoutPeer();
    this.s.paired = false;
    this.newView();
  }

  /** Without a peer there is no log, and every revision counts as shared. */
  private withoutPeer(): void {
    const s = this.s;
    s.log = [];
    s.pruned = s.seq;
    s.confirmed = null;
    for (const names of s.held.values()) {
      for (const list of names.values()) {
        for (const r of list) {
          if (!s.shared.has(r.rev)) s.shared.set(r.rev, this.clock());
        }
      }
    }
    s.knewBefore = null;
    s.decision = null;
    s.waiting = null;
  }

  // --- Sections 8 and 9: import --------------------------------------------

  /** A conflict that Home deleted. */
  private importCleared({ collection, rev, replaces }: Cleared): void {
    const s = this.s;
    if (s.removedCollections.has(collection)) return;
    const old = s.cleared.get(collection);
    if (!old?.has(rev)) this.news.push(rev);
    const all = new Set([...old?.get(rev) ?? [], ...replaces]);
    s.cleared.set(collection, new Map(old).set(rev, [...all]));
    const own = [...s.held.get(collection)?.values() ?? []].flat()
      .find((r) => r.rev === rev);
    const now = this.clock();
    const shared = this.mutation === 72 ? own?.time : s.shared.get(rev);
    this.name(collection, own?.replaces ?? [], shared ?? now);
    this.name(collection, all, now);
    this.marks.delete(collection);
    this.recheck(collection);
  }

  /**
   * The history of these counts from `since`, unless it did before. A node trusts
   * only what it had itself: the cleared version, and when that was shared.
   */
  private name(id: string, marks: Iterable<Position>, since: number): void {
    const named = new Map(this.s.named.get(id));
    for (const p of marks) {
      named.set(p, Math.min(since, named.get(p) ?? since));
    }
    this.s.named.set(id, named);
  }

  private store(r: Revision): void {
    const s = this.s;
    const over = s.cleared.get(r.collection);
    if (
      over?.has(r.rev) && this.mutation !== 50 && this.mutation !== 51
    ) return;
    if (!s.shared.has(r.rev)) s.shared.set(r.rev, this.clock());
    const list = this.revisions(r.collection, r.name);
    if (list.some((h) => h.rev === r.rev)) return;
    const next = [...list, r];
    this.setRevisions(r.collection, r.name, next);
    this.hooks.stored(this, r);
  }

  private importRevision(r: Revision): void {
    const s = this.s;
    if (this.role === 'facade') {
      if (s.removedCollections.has(r.collection)) return;
      if (!s.rejected.has(r.rev)) this.store(r);
      return;
    }
    if (s.archive.has(r.rev)) return;
    if (this.revisions(r.collection, r.name).some((h) => h.rev === r.rev)) {
      this.store(r); // it is shared now
      return;
    }
    const seals = s.roots.get(r.collection)?.seals;
    const opens = seals?.includes(r.key) ?? false;
    if (r.invalid || !opens) {
      s.quarantine.set(r.rev, r);
      if (!s.removedCollections.has(r.collection)) {
        this.concern(r.collection, r.name); // 3: also for a rejected one
      }
      this.hooks.stored(this, r);
      const what = { rev: r.rev, collection: r.collection };
      this.logOther({ type: 'rejected', ...what });
      s.refused.push(what);
      return;
    }
    if (s.removedCollections.has(r.collection)) {
      s.archive.set(r.rev, r);
      this.hooks.stored(this, r);
      return;
    }
    this.store(r);
  }

  private importOther(entry: OtherEntry): void {
    const s = this.s;
    switch (entry.type) {
      case 'started':
      case 'merged':
        return;
      case 'key-ready':
        s.ready.add(entry.key);
        return;
      case 'device': {
        const { device, version } = entry.record;
        if (s.removedDevices.has(device)) return;
        if ((s.devices.get(device)?.version ?? 0) < version) {
          s.devices.set(device, entry.record);
          this.hooks.recordStored(this, entry.record);
        }
        return;
      }
      case 'device-removed':
        this.forgetDevice(entry.device);
        return;
      case 'collection-removed':
        this.forgetCollection(entry.id);
        return;
      case 'cleared':
        this.importCleared(entry);
        return;
      case 'refused':
        if (!s.refusedEdits.has(entry.edit)) {
          s.refusedEdits.set(entry.edit, this.clock());
        }
        return;
      case 'rejected':
        this.reject(entry);
    }
  }

  private reject({ rev, collection }: Refused): void {
    this.s.rejected.add(rev);
    for (const [name, list] of this.s.held.get(collection) ?? []) {
      const rest = list.filter((r) => r.rev !== rev);
      if (rest.length !== list.length) {
        this.setRevisions(collection, name, rest);
      }
    }
  }

  /** 8.4, `changes`: rejection and confirmation in one transaction. */
  confirmWith(after: Cut, rejected: readonly Refused[]): void {
    for (const r of rejected) this.reject(r);
    this.confirm(after);
    this.refresh();
  }

  /** The Facade answered a `changes` call with these. */
  reported(rejected: readonly Refused[]): void {
    this.s.refused = this.s.refused.filter((r) => !rejected.includes(r));
  }

  /** A page is applied together with the new `processed`. */
  apply(page: Page): void {
    const content = () => {
      for (const e of page.entries) {
        if (e.type === 'revision') {
          this.importRevision(e.revision);
          if (!this.s.removedCollections.has(e.revision.collection)) {
            this.setLatest(e.revision.collection, this.peer, e.at);
          }
        } else {
          this.importOther(e);
          if (e.type === 'rejected') {
            this.setLatest(e.collection, this.peer, e.at);
          }
        }
      }
      this.refresh();
    };
    if (this.mutation === 6) this.split = content;
    for (const e of page.entries) {
      this.notePeer(e.at);
    }
    if (page.through !== null) {
      this.notePeer(page.through);
    }
    this.s.processed = page.through;
    if (this.mutation !== 6) content();
  }

  /** Mutation 6: the second half of a page that should be one transaction. */
  finishSplit(): void {
    const content = this.split;
    this.split = null;
    content?.();
  }

  private notePeer(at: Position): void {
    const run = runOf(at);
    const seen = this.s.peerSeen.get(run) ?? 0;
    this.s.peerSeen.set(run, Math.max(seen, seqOf(at)));
  }

  /** The peer has processed our log up to here. */
  confirm(through: Cut): void {
    const s = this.s;
    if (through === null || !this.contains(through)) return;
    const seq = seqOf(through);
    if (seq > seqOf(s.confirmed)) s.confirmed = through;
    if (seq <= s.pruned) return;
    s.pruned = seq;
    for (const e of s.log) {
      if (seqOf(e.at) > seq) continue;
      if (e.type === 'refused') s.refusedEdits.delete(e.edit);
      if (e.type !== 'revision') continue;
      if (!s.shared.has(e.at)) s.shared.set(e.at, this.clock());
    }
    s.log = s.log.filter((e) => seqOf(e.at) > seq);
  }

  outgoing(after: Cut, size: number): Page | 'full_needed' {
    if (!this.contains(after) || seqOf(after) < this.s.pruned) {
      return 'full_needed';
    }
    const seq = seqOf(after);
    const rest = this.s.log.filter((e) => seqOf(e.at) > seq);
    const entries = rest.slice(0, size);
    const through = entries.length < rest.length
      ? entries[entries.length - 1].at
      : this.s.head;
    return { entries, through, head: this.s.head };
  }

  /** The peer's `runs` from a `hello` or `resume`. */
  receiveTable(runs: readonly Run[]): void {
    const s = this.s;
    s.peerTable = runs;
    const news = runs.filter((r) => !s.peerRunsSeen.has(r.run));
    for (const r of news) s.peerRunsSeen.add(r.run);
    if (news.length > 0 && this.mutation !== 34) this.newView();
  }

  /** 7.4 row 4: a catching up that began at `since` has finished. */
  caughtUp(since: number): void {
    this.s.caughtUpAt = Math.max(this.s.caughtUpAt, since);
    if (!this.wantsCatchUp) return;
    this.wantsCatchUp = false;
    for (const id of [...this.s.held.keys()]) this.removeDeleted(id);
    this.refresh();
  }

  /** 8.4: this node was rolled back. */
  noticeRollback(theirs: State): void {
    const old = this.s.knewBefore;
    const { processed } = theirs;
    const same = old !== null &&
      (old.processed === processed || this.mutation === 39);
    if (this.role === 'home' && !same) { // another rollback
      const ids = new Set(this.s.roots.keys());
      this.s.knewBefore = { processed, ids };
    }
    this.newView();
  }

  /** 10.1: does the decision stand, or is this another rollback? */
  decisionStands(theirs: State): boolean {
    const d = this.s.decision;
    if (!d) return false;
    if (this.mutation === 30) return true;
    return theirs.processed === d.processed;
  }

  // --- Section 8.5: full exchange ------------------------------------------

  private everyRevision(): Map<Position, Revision> {
    const found = new Map<Position, Revision>();
    for (const names of this.s.held.values()) {
      for (const list of names.values()) {
        for (const r of list) found.set(r.rev, r);
      }
    }
    for (const e of this.s.log) {
      if (e.type === 'revision' && !this.s.rejected.has(e.at)) {
        found.set(e.at, e.revision);
      }
    }
    return found;
  }

  private everyCleared(): Cleared[] {
    return [...this.s.cleared].flatMap(([collection, all]) =>
      [...all].map(([rev, replaces]) => ({ collection, rev, replaces }))
    );
  }

  all(cursor: string | null, size: number): AllPage {
    const found = this.everyRevision();
    let revs = [...found.keys()].sort();
    if (this.mutation === 7) revs = revs.filter((p) => this.s.shared.has(p));
    const first = cursor === null;
    if (cursor !== null) revs = revs.filter((p) => p > cursor);
    const page = revs.slice(0, size);
    return {
      devices: first ? [...this.s.devices.values()] : [],
      removedDevices: first ? [...this.s.removedDevices] : [],
      removedCollections: first ? [...this.s.removedCollections] : [],
      cleared: first && this.mutation !== 53 ? this.everyCleared() : [],
      refusedEdits: first ? [...this.s.refusedEdits.keys()] : [],
      revisions: page.map((p) => found.get(p)!),
      next: page.length < revs.length ? page[page.length - 1] : null,
    };
  }

  /** 10.1: revisions with a key that Home cannot get, by collection. */
  unopened(pages: readonly AllPage[]): Map<string, Revision[]> {
    const s = this.s;
    const out = new Map<string, Revision[]>();
    const all = pages.flatMap((p) => p.devices)
      .filter((d) => s.devices.has(d.device));
    const removed = new Set([
      ...s.removedCollections,
      ...pages.flatMap((p) => p.removedCollections),
    ]);
    const gone = new Set(pages.flatMap((p) => p.removedDevices));
    for (const r of pages.flatMap((p) => p.revisions)) {
      const id = r.collection;
      if (removed.has(id) || s.roots.get(id)?.seals.includes(r.key)) continue;
      const got = all.some((d) =>
        !gone.has(d.device) && d.seals[id]?.includes(r.key)
      );
      if (!got) out.set(id, [...out.get(id) ?? [], r]);
    }
    return out;
  }

  /** The pages of `all`; part of the transaction of step 3. */
  importPages(pages: readonly AllPage[], back: boolean): void {
    const s = this.s;
    for (const page of pages) {
      for (const d of page.removedDevices) this.forgetDevice(d);
      for (const id of page.removedCollections) {
        if (!s.removedCollections.has(id)) this.forgetCollection(id);
      }
      for (const theirs of page.devices) {
        const mine = s.devices.get(theirs.device);
        if (mine) this.takeRoots(theirs, mine);
      }
      for (const c of page.cleared) this.takeMark(c, back);
      for (const edit of page.refusedEdits) {
        this.importOther({ type: 'refused', edit });
      }
      for (const r of page.revisions) {
        this.importRevision(r);
      }
    }
    if (this.mutation === 31) this.refresh();
  }

  /**
   * 7.5: only Home makes marks. If it was not rolled back it has them all, so
   * it takes nothing from the Facade's, and one that it lacks is false.
   */
  private takeMark(mark: Cleared, back: boolean): void {
    const { collection, rev } = mark;
    if (back ? this.mutation !== 65 : this.mutation === 64) {
      this.importCleared(mark);
      return;
    }
    const known = this.s.cleared.get(collection)?.has(rev) ?? false;
    if (known && this.mutation === 66) this.importCleared(mark);
    if (known || this.s.removedCollections.has(collection)) return;
    this.hooks.falseMark(rev);
  }

  /** 10.1, keys: every root Home lacks, whatever the versions. */
  private takeRoots(theirs: DeviceRecord, mine: DeviceRecord): void {
    const s = this.s;
    if (this.mutation === 16 && theirs.version <= mine.version) return;
    for (const [path, id] of Object.entries(theirs.access)) {
      const old = s.roots.get(id);
      const seals = [...(old?.seals ?? [])];
      for (const key of theirs.seals[id]) {
        if (!seals.includes(key)) seals.push(key);
      }
      s.roots.set(id, { path: old?.path ?? path, seals });
    }
  }

  /**
   * 8.5 step 3, one transaction: import, 10.1 and `merged`. Returns H.
   * `facade` is F.
   */
  finishImport(
    pages: readonly AllPage[],
    rollback: State | null,
    facade: Cut,
    back: boolean, // Home was rolled back, also if 10.1 is decided already
  ): Cut {
    const s = this.s;
    if (this.mutation !== 31) this.importPages(pages, back);
    const theirs = pages.flatMap((p) => p.devices);
    for (const d of theirs) {
      if (!s.devices.has(d.device)) this.forgetDevice(d.device);
    }
    if (rollback) {
      const has = new Set([
        ...theirs.flatMap((d) => Object.values(d.access)),
        ...pages.flatMap((p) => p.revisions.map((r) => r.collection)),
      ]);
      this.decideAccess(theirs, s.knewBefore?.ids ?? new Set(), has);
      s.decision = { processed: rollback.processed };
    }
    this.dropRemoved();
    for (const root of s.roots.values()) {
      s.ready.add(root.seals[root.seals.length - 1]);
    }
    s.knewBefore = null;
    if (this.mutation !== 18) this.logOther({ type: 'merged' });
    this.refresh();
    for (const id of s.held.keys()) this.setLatest(id, 'home', s.head!);
    const sent = this.heldNow().map((r) => r.rev);
    s.waiting = { merged: s.head, facade, sent };
    return s.head;
  }

  /** The table "Access" of 10.1. */
  private decideAccess(
    theirs: readonly DeviceRecord[],
    knew: ReadonlySet<string>,
    has: ReadonlySet<string>, // collections the Facade has
  ): void {
    const s = this.s;
    for (const f of theirs) {
      for (const [path, id] of Object.entries(f.access)) {
        if (s.removedCollections.has(id) || !s.roots.has(id)) continue;
        if (![...s.paths.values()].includes(id)) s.paths.set(path, id);
      }
    }
    const pathOf = new Map([...s.paths].map(([path, id]) => [id, path]));
    for (const f of theirs) {
      const h = s.devices.get(f.device);
      if (!h) continue;
      const mine = new Set(Object.values(h.access));
      const other = new Set(Object.values(f.access));
      const access: Record<string, string> = {};
      for (const id of new Set([...mine, ...other])) {
        const path = pathOf.get(id);
        if (s.removedCollections.has(id) || !path) continue;
        const both = mine.has(id) && other.has(id);
        const homeOnly = !other.has(id) && !has.has(id);
        const facadeOnly = !mine.has(id) && !knew.has(id);
        if (both || homeOnly || facadeOnly || this.mutation === 23) {
          access[path] = id;
        } else {
          this.hooks.listed(f.device, id);
        }
      }
      const version = Math.max(h.version, f.version) + 1;
      const asTheirs = this.sameKeyring(f, access);
      if (this.mutation === 38 && asTheirs) s.devices.set(f.device, f);
      else if (asTheirs && this.sameKeyring(h, access)) {
        // 6. A copy, so that the checks do not take it for the Facade's own.
        const higher = { ...(f.version > h.version ? f : h) };
        this.hooks.recordMade(higher, [h, f]);
        s.devices.set(f.device, higher);
      } else this.setDevice(f.device, version, access, [f]);
    }
    // "Every device whose keyring lacks a root", so also those only Home has.
    for (const d of [...s.devices.values()]) {
      if (theirs.some((f) => f.device === d.device)) continue;
      if (!this.sameKeyring(d, d.access)) {
        this.setDevice(d.device, d.version + 1, d.access);
      }
    }
  }

  private sameKeyring(
    d: DeviceRecord,
    access: Readonly<Record<string, string>>,
  ): boolean {
    const ids = Object.entries(access);
    return ids.length === Object.keys(d.access).length &&
      ids.every(([path, id]) =>
        d.access[path] === id &&
        d.seals[id].length === this.s.roots.get(id)!.seals.length
      );
  }

  /** 8.5 step 4, first page: removals, devices and `key-ready`. */
  mergeEntries(): OtherEntry[] {
    const s = this.s;
    return [
      ...[...s.removedDevices].map((device) =>
        ({ type: 'device-removed', device }) as const
      ),
      ...[...s.removedCollections].map((id) =>
        ({ type: 'collection-removed', id }) as const
      ),
      ...[...s.devices.values()].map((record) =>
        ({ type: 'device', record }) as const
      ),
      ...[...s.roots].map(([collection, { seals }]) =>
        ({
          type: 'key-ready',
          collection,
          key: seals[seals.length - 1],
        }) as const
      ),
      ...(this.mutation === 54 ? [] : this.everyCleared()).map((c) =>
        ({ type: 'cleared', ...c }) as const
      ),
    ];
  }

  /** 8.5 step 4: what Home holds now. */
  heldNow(): Revision[] {
    const all: Revision[] = [];
    for (const names of this.s.held.values()) {
      for (const list of names.values()) all.push(...list);
    }
    return all.sort((a, b) => a.rev < b.rev ? -1 : 1);
  }

  quarantined(): Refused[] {
    return [...this.s.quarantine.values()].map((r) => ({
      rev: r.rev,
      collection: r.collection,
    }));
  }

  /** The pages of `merge`; part of the transaction of `resume`. */
  mergePages(pages: readonly MergePage[]): void {
    for (const page of pages) {
      for (const e of page.entries) this.importOther(e);
      for (const r of page.rejected) this.reject(r);
      for (const r of page.revisions) {
        this.importRevision(r);
      }
    }
    this.refresh();
  }

  /** After `resume` the Facade has everything that `merge` carried. */
  merged(revs: Iterable<Position>): void {
    for (const p of revs) {
      if (!this.s.shared.has(p)) this.s.shared.set(p, this.clock());
    }
  }

  /** The peer's log counts as applied up to `cut`, in all its runs. */
  /**
   * 8.5, end: Home learns that `resume` was applied, from its answer or from
   * the next `hello`.
   */
  resumed(runs: readonly Run[]): void {
    const { merged, facade, sent } = this.s.waiting!;
    if (this.mutation !== 40) this.s.waiting = null; // 40: read literally
    this.resume(facade, runs);
    this.confirm(merged);
    this.merged(sent);
  }

  /** The answer to `resume` was lost, but the Facade has applied it. */
  answerWasLost(theirs: State): boolean {
    const { waiting } = this.s;
    return waiting !== null && this.mutation !== 41 &&
      theirs.processed !== null &&
      this.contains(theirs.processed) &&
      seqOf(theirs.processed) >= seqOf(waiting.merged);
  }

  /**
   * 8.5: `merged` is new in every exchange. So a `resume` that names a processed
   * one arrives again, and must not set `processed` back.
   */
  hasResumed(merged: Cut): boolean {
    return this.mutation !== 67 && merged !== null &&
      this.peerProcessed(merged);
  }

  resume(cut: Cut, runs: readonly Run[]): void {
    const s = this.s;
    s.processed = cut;
    s.filled = true;
    if (cut !== null) {
      const seq = seqOf(cut);
      this.notePeer(cut);
      for (const r of runs) {
        if (r.first <= seq) this.notePeer(`${r.run}.${Math.min(r.last, seq)}`);
      }
      this.latestFromHeld(runs, seq);
      if (this.role === 'facade') { // `merged` counts for every collection
        for (const id of s.held.keys()) this.setLatest(id, 'home', cut);
      }
    }
    this.receiveTable(runs);
  }

  /**
   * 11.1 after a full exchange: only positions that count as processed. One in
   * the log of a Facade that was replaced goes, or no token would be covered.
   */
  private latestFromHeld(runs: readonly Run[], seq: number): void {
    for (const [id, names] of this.s.held) {
      let latest = this.dav(id)[this.peer];
      if (!runsContain(runs, latest)) latest = null;
      for (const list of names.values()) {
        for (const r of list) {
          const at = seqOf(r.rev);
          if (at <= seq && at > seqOf(latest) && runsContain(runs, r.rev)) {
            latest = r.rev;
          }
        }
      }
      if (latest === null && this.mutation === 68) continue;
      this.setLatest(id, this.peer, latest);
    }
  }

  // --- Sections 7.4 and 7.5: keeping and removing --------------------------

  /** `early`: a Facade that runs out of space shortens row 3 to nothing. */
  cleanUp(early = false): void {
    for (const id of [...this.s.held.keys()]) {
      this.sweep(id);
      this.removeDeleted(id);
      this.removeHistory(id, early ? 0 : KEEP);
    }
    this.refresh();
  }

  /**
   * 7.5, Home only: deletes the conflicts that have lost for `days`.
   * What an app sees does not change.
   */
  clearConflicts(days: number): void {
    const s = this.s;
    for (const id of [...s.held.keys()]) {
      for (const name of [...s.held.get(id)!.keys()]) {
        const first = this.conflictsToClear(id, name, days * DAY);
        for (;;) { // one by one: the last one decides about the next
          const [r] = this.conflictsToClear(id, name, days * DAY);
          if (!r) break;
          // With 0 days a broken rule would clear at once what it brings back.
          if (this.mutation === 50 && !first.includes(r)) break;
          const winner = this.winnerOver(id, r);
          this.hooks.conflictCleared(r, winner);
          const { rev } = r;
          this.importCleared({ collection: id, rev, replaces: r.replaces });
          this.sweep(id); // may add to `replaces`
          const replaces = s.cleared.get(id)?.get(rev) ?? r.replaces;
          this.logOther({ type: 'cleared', collection: id, rev, replaces });
          s.losing.delete(rev);
          this.refresh();
        }
      }
    }
    for (const [edit, since] of s.refusedEdits) {
      if (this.clock() - since >= days * DAY) s.refusedEdits.delete(edit);
    }
    this.refresh();
  }

  private conflictsToClear(id: string, name: string, time: number): Revision[] {
    const s = this.s;
    const { shown, candidates } = this.choice(id, name);
    const { hidden } = this.view(id);
    return candidates.filter((r) => {
      if (r.kind === 'deleted' && this.mutation !== 60) return false;
      if (r === shown) {
        // 7.3: hidden behind another name. Nothing may appear in its place.
        if (!hidden.some((h) => h.rev === r.rev)) return false;
        const others = candidates.some((c) => c !== r && c.kind !== 'deleted');
        if (others && this.mutation !== 55) return false;
      }
      if (!s.shared.has(r.rev) && s.paired && this.mutation !== 56) {
        return false;
      }
      const since = this.mutation === 59
        ? s.shared.get(r.rev) ?? 0
        : s.losing.get(r.rev);
      return since !== undefined && this.clock() - since >= time;
    });
  }

  /** What is shown instead of it: under the same name, or the same UID. */
  private winnerOver(id: string, r: Revision): Position {
    const { shown } = this.choice(id, r.name);
    if (shown && shown.rev !== r.rev) return shown.rev;
    return [...this.view(id).visible.values()]
      .find((v) => v.uidTag === r.uidTag)!.rev;
  }

  /**
   * 7.5: removes cleared revisions. What they had replaced stays, as history
   * (7.4, row 3). Its own marks are added to theirs, so that nothing becomes a
   * candidate when it goes, in whatever order and on whichever node.
   */
  private sweep(id: string): void {
    const cleared = this.s.cleared.get(id);
    const names = this.s.held.get(id);
    if (!cleared || !names) return;
    const held = [...names.values()].flat();
    const all = new Map<Position, readonly Position[]>();
    for (const [rev, replaces] of cleared) {
      const more = this.mutation === 61 ? replaces : this.older(held, replaces);
      all.set(rev, more);
      const late = this.mutation === 75 // as if the cleared one had named them
        ? Math.min(...replaces.map((p) => this.s.named.get(id)!.get(p)!))
        : this.clock();
      this.name(id, more, late);
    }
    this.s.cleared.set(id, all);
    // What is shown stays until something else can be shown (7.4).
    const props = this.choice(id, PROPS).shown;
    const gone = held.filter((r) => cleared.has(r.rev) && r !== props);
    if (this.mutation === 51 || this.mutation === 69) {
      const marks = new Set([...all.values()].flat());
      gone.push(
        ...held.filter((r) =>
          marks.has(r.rev) && !cleared.has(r.rev) && this.s.shared.has(r.rev)
        ),
      );
    }
    if (gone.length > 0) {
      this.take(id, new Set(gone.map((r) => r.rev)), true);
    }
    // Nothing is remembered.
    if (this.mutation === 50 || this.mutation === 51) {
      this.s.cleared.delete(id);
      this.s.named.delete(id);
    }
  }

  /** These marks, and those of every shared revision that one of them names. */
  private older(
    held: readonly Revision[],
    marks: readonly Position[],
  ): readonly Position[] {
    const byRev = new Map(held.map((r) => [r.rev, r]));
    const all = new Set(marks);
    for (const p of all) { // also those that are added meanwhile
      if (!this.s.shared.has(p)) continue;
      for (const q of byRev.get(p)?.replaces ?? []) all.add(q);
    }
    return [...all];
  }

  /** For the checks: held, although a cleared one replaced it long ago. */
  leftOver(id: string): Position[] {
    const held = [...this.s.held.get(id)?.values() ?? []].flat();
    const named = this.s.named.get(id);
    return held.filter((r) =>
      r.kind !== 'props' && this.sharedFor(r, KEEP) &&
      this.clock() - (named?.get(r.rev) ?? Infinity) >= KEEP
    ).map((r) => r.rev);
  }

  private sharedFor(r: Revision, time: number): boolean {
    const since = this.s.shared.get(r.rev);
    return since !== undefined && this.clock() - since >= time;
  }

  private take(
    id: string,
    gone: ReadonlySet<Position>,
    quiet = false,
  ): void {
    const names = this.s.held.get(id)!;
    const emptied: string[] = [];
    for (const [name, list] of [...names]) {
      const kept = list.filter((r) => !gone.has(r.rev));
      if (kept.length === list.length) continue;
      for (const { rev, replaces } of list) {
        if (!gone.has(rev) || this.mutation === 77) continue;
        for (const p of replaces) this.cleanedNames.add(p);
      }
      if (kept.length > 0) names.set(name, kept);
      else {
        names.delete(name);
        emptied.push(name);
      }
    }
    for (const p of gone) {
      this.s.shared.delete(p);
      this.s.losing.delete(p);
      this.hooks.removed(this, p);
    }
    this.marks.delete(id);
    this.recheck(id);
    const unseen = emptied.filter((name) =>
      quiet && !this.view(id).visible.has(name) && this.mutation !== 58
    );
    this.forgetNames(id, emptied.filter((name) => !unseen.includes(name)));
    this.forgetUnseen(id, unseen);
  }

  /**
   * The name was gone for apps already. Only tokens from before that moment
   * miss it, so today's tokens stay good. But if it came in this transaction, a
   * phone may have it from the other node, and nothing here can name it any more.
   */
  private forgetUnseen(id: string, names: readonly string[]): void {
    if (names.length === 0) return;
    const dav = this.dav(id);
    const changed = new Map(dav.changed);
    for (const name of names) {
      const cameNow = this.touched.get(id)?.delete(name) ?? false;
      const last = !cameNow && changed.get(name) || this.nextPos();
      this.s.floors.set(id, Math.max(this.s.floors.get(id) ?? 0, last));
      changed.delete(name);
    }
    this.s.dav.set(id, { ...dav, changed });
  }

  /**
   * Names are only inside the revisions: nothing is left to report. So no token
   * from before this moment is good any more (11.1).
   */
  private forgetNames(id: string, names: readonly string[]): void {
    if (names.length === 0) return;
    const dav = this.dav(id);
    const changed = new Map(dav.changed);
    for (const name of names) changed.delete(name);
    this.s.dav.set(id, { ...dav, changed });
    this.s.floors.set(id, this.nextPos());
  }

  /** 7.4: since when something shared, or cleared, replaces it; the earliest. */
  private replacedSince(id: string): Map<Position, number> {
    const out = new Map(this.mutation === 70 ? [] : this.s.named.get(id));
    for (const list of this.s.held.get(id)!.values()) {
      for (const r of list) {
        const since = this.s.shared.get(r.rev);
        if (since === undefined) continue;
        for (const p of r.replaces) {
          out.set(p, Math.min(since, out.get(p) ?? since));
        }
      }
    }
    return out;
  }

  /** Row 4: a deleted object as a whole, with everything it replaces. */
  private removeDeleted(id: string): void {
    for (const [name, list] of [...this.s.held.get(id)!]) {
      if (this.choice(id, name).shown?.kind !== 'deleted') continue;
      if (this.mutation === 13) {
        const old = list.filter((r) => this.sharedFor(r, KEEP));
        if (old.length > 0) this.take(id, new Set(old.map((r) => r.rev)));
        continue;
      }
      const marks = new Set(list.flatMap((r) => r.replaces));
      const all = [...list];
      for (const [other, revs] of this.s.held.get(id)!) {
        if (other === name || this.mutation === 28 || other === PROPS) continue;
        all.push(...revs.filter((r) => marks.has(r.rev)));
      }
      const last = this.lastChange(id, all);
      if (last === null || this.clock() - last < KEEP) continue;
      if (
        this.s.paired && this.s.caughtUpAt <= last && this.mutation !== 35
      ) {
        this.wantsCatchUp = true;
        continue;
      }
      this.take(id, new Set(all.map((r) => r.rev)));
    }
  }

  /**
   * When the last of these was shared, and replaced unless it is a candidate:
   * one can be shown for years before something under another name replaces it.
   * `null`: not yet.
   */
  private lastChange(id: string, all: readonly Revision[]): number | null {
    const marks = this.marksIn(id);
    const replaced = this.replacedSince(id);
    let last = -Infinity;
    for (const { rev } of all) {
      const shared = this.s.shared.get(rev);
      if (shared === undefined) return null;
      last = Math.max(last, shared);
      if (!marks.has(rev) || this.mutation === 73) continue;
      const since = replaced.get(rev);
      if (since === undefined) return null;
      last = Math.max(last, since);
    }
    return last;
  }

  /**
   * Row 3: the history. The days also count from when it was shared itself: a
   * forged version can name one that is written long after it.
   */
  /** Since when newer properties have been shared. They leave the history only because of these. */
  private propsSince(id: string, r: Revision): number | undefined {
    if (this.choice(id, PROPS).shown === r) return undefined;
    const since = this.revisions(id, PROPS)
      .filter((one) => one !== r && one.replaces.includes(r.rev))
      .map((one) => this.s.shared.get(one.rev))
      .filter((at) => at !== undefined);
    return since.length > 0 ? Math.min(...since) : undefined;
  }

  private removeHistory(id: string, time: number): void {
    const s = this.s;
    const marks = this.marksIn(id);
    const replaced = this.replacedSince(id);
    const gone = new Set<Position>();
    for (const list of s.held.get(id)!.values()) {
      for (const r of list) {
        const since = r.kind === 'props' && this.mutation !== 80
          ? this.propsSince(id, r)
          : replaced.get(r.rev);
        if (!marks.has(r.rev) || since === undefined) continue;
        const own = this.mutation === 74 ? 0 : time;
        if (this.sharedFor(r, own) && this.clock() - since >= time) {
          gone.add(r.rev);
        }
      }
    }
    // Apps notice nothing when the last one of an object goes that was not shown
    // because of a cleared one (11.1). These last, as an object can have both.
    const named = this.s.named.get(id);
    const quiet = [...gone].filter((p) =>
      named?.has(p) && this.mutation !== 71
    );
    for (const p of quiet) gone.delete(p);
    if (gone.size > 0) this.take(id, gone);
    if (quiet.length > 0) this.take(id, new Set(quiet), true);
  }
}

/** What a new revision replaces, and what its author built on. */
interface Basis {
  readonly replaces: readonly Position[];
  readonly base: readonly Position[];
}

function deletion(collection: string, name: string) {
  return {
    collection,
    name,
    kind: 'deleted',
    uidTag: null,
    body: 0,
    invalid: false,
  } as const;
}
