// The store as the link sees it. See the Home-Facade API, section 12.2. Each method that changes something
// is one transaction. Its guard runs inside: it throws when the session has ended, and then nothing changes.
import type { Cut, Id, Position, Run } from '#altay/contract/ids.ts';
import type {
  Entry,
  LogPage,
  RefusedEntry,
  Revision,
  State,
} from '#altay/contract/revision.ts';
import type { Bytes } from '#altay/crypto/bytes.ts';
import type { AllPage, DeviceUse, MergePage } from '#altay/net/link-calls.ts';
import { changeKeyrings, prepareAccess } from '../access.ts';
import type { CatchUp } from '../catch-up.ts';
import { prepareCleared, type PreparedCleared } from '../cleared.ts';
import { type Database, rows, run } from '../database.ts';
import { Draft } from '../draft.ts';
import { prepareImport } from '../import.ts';
import {
  contains,
  hasProcessed,
  isAhead,
  isOwn,
  readNode,
  type Role,
  saltOf,
  setSalt,
} from '../log.ts';
import { prepareRefused } from '../refuse.ts';
import { StorageFullError, type Store } from '../store.ts';
import type { NewUses } from '../uses-here.ts';
import { applyEntries, dropCollection, reject } from './apply.ts';
import { allPage, dropAside, hasAside, putAside } from './aside.ts';
import { processedUpTo, rolledBack, seqOf } from './cuts.ts';
import {
  forgetExchange,
  type Greeting,
  receiveHello,
  resumed,
  UnexpectedRollback,
} from './exchange.ts';
import { type Peer, writeLink } from './keep.ts';
import { PAGE_LIMITS, type PageLimits } from './limits.ts';
import { mergePages, prepareResume } from './merge.ts';
import { confirm, isConfirmed, outgoing } from './outgoing.ts';
import {
  headOf,
  noteProcessed,
  peerRunsOf,
  readCuts,
  receiveTable,
  runsOf,
  setProcessed,
  stateOf,
} from './peer.ts';
import {
  type FalseRemovals,
  prepareTakeOver,
  type TakeOver,
} from './take-over.ts';

export type Guard = () => void;

/** The page does not continue the log that this node has processed. */
export class WrongCutError extends Error {
  override name = 'WrongCutError';
  constructor(readonly processed: Cut) {
    super('the page does not continue the log');
  }
}

/** The Facade gives something a position that only Home can give. Nothing of the page is applied. */
export class FalsePositionError extends Error {
  override name = 'FalsePositionError';
  constructor() {
    super('a position of this node from the peer');
  }
}

function requireNone(
  cuts: readonly Cut[],
  isFalse: (cut: Cut) => boolean,
): void {
  if (cuts.some(isFalse)) throw new FalsePositionError();
}

export type TakenOver = {
  merged: Position;
  /** What Home has never removed. It was ignored, and the admin must be told of it. */
  falseRemovals: FalseRemovals;
};

export class LinkStore {
  readonly #store: Store;
  readonly #limits: PageLimits;
  /** Home: the view of the moment when `merged` was logged. */
  #merging: { db: Database; close: () => void; home: Position } | null = null;

  /** Home: the run that began because of a question that is still open. */
  #begun: Id | null = null;

  constructor(store: Store, limits: PageLimits = PAGE_LIMITS) {
    this.#store = store;
    this.#limits = limits;
  }

  get role(): Role {
    return this.#store.role;
  }

  #look<T>(work: (db: Database) => T): T {
    return this.#store.look(work);
  }

  head(): Cut {
    return this.#look(headOf);
  }

  processed(): Cut {
    return this.#look((db) => readCuts(db).processed);
  }

  runs(): Run[] {
    return this.#look(runsOf);
  }

  /** Home: for device passwords. */
  salt(): Bytes {
    return this.#look(saltOf)!;
  }

  contains(cut: Cut): boolean {
    return this.#look((db) => contains(db, cut));
  }

  isPaired(): boolean {
    return this.#look((db) => readNode(db).paired === 1);
  }

  state(): State {
    return this.#look((db) => stateOf(db, this.#store.clock()));
  }

  outgoing(after: Cut): LogPage | 'full-needed' {
    return this.#look((db) => outgoing(db, after, this.#limits));
  }

  /** Is there something for the peer after this position? A start of this node is nothing that anybody waits for. */
  hasUnsent(after: Cut): boolean {
    const page = this.outgoing(after);
    return page !== 'full-needed' &&
      page.entries.some(({ type }) => type !== 'started');
  }

  onGrowth(listener: () => void): () => void {
    let last = this.head();
    return this.#store.onCommit(() => {
      const head = this.head();
      if (head === last) return;
      last = head;
      listener();
    });
  }

  // Which devices are used at the Facade (amendment 37). It has no part in the log and in the rules of syncing.

  now(): number {
    return this.#store.clock();
  }

  /** Facade: what was noted after this number. */
  usesSince(number: number): NewUses {
    return this.#store.usesHere.since(number);
  }

  /** Facade: a device is used for the first time since the start. */
  onFirstUse(listener: (() => void) | null): void {
    this.#store.usesHere.onFirst(listener);
  }

  /**
   * Home. `theirNow`: what the clock of the Facade said. `false` when there was no room, so that the Facade says it
   * again. That is no failure of the link.
   */
  noteUsesAway(uses: readonly DeviceUse[], theirNow: number): boolean {
    try {
      this.#store.noteUsesAway(uses, theirNow);
      return true;
    } catch (error) {
      if (error instanceof StorageFullError) return false;
      throw error;
    }
  }

  catchUp(run: CatchUp | null): void {
    this.#store.setCatchUp(run);
  }

  /** Changes when this node must not go on with its run. The session ends then, as with a restart. */
  get run(): Id {
    return this.#store.run;
  }

  /**
   * The peer has more of the present run than this node: the machine goes on from a snapshot with its memory in it. This
   * run would give positions to new changes that others have already.
   */
  #goesOnTwice(db: Database, { processed }: State): boolean {
    return isAhead(db, this.#store.run, processed);
  }

  /** `change` runs in a transaction of its own. */
  async #commit<T>(
    guard: Guard,
    change: (db: Database) => T,
    urgent = false,
  ): Promise<T> {
    return await this.#store.write((db) =>
      Promise.resolve(this.#store.commit(() => {
        guard();
        return change(db);
      }, { urgent }))
    );
  }

  /** The peer has processed this log up to here. On a Facade together with what Home refused (8.4). */
  async confirm(
    through: Cut,
    guard: Guard,
    rejected: readonly Position[] = [],
  ): Promise<void> {
    const nothing = rejected.length === 0 &&
      this.#look((db) => isConfirmed(db, through));
    if (nothing) return guard();
    await this.#commit(guard, (db) => {
      for (const rev of rejected) reject(db, rev);
      confirm(db, through, this.#store.clock());
    }, true);
  }

  /** A page of the peer's log together with the new `processed`. `after`: where the page begins. */
  async apply(
    { entries, through }: Pick<LogPage, 'entries' | 'through'>,
    after: Cut,
    guard: Guard,
  ): Promise<void> {
    if (this.role === 'home') {
      this.#look((db) =>
        requireNone(
          [through, ...entries.map(({ at }) => at)],
          (at) => isOwn(db, at),
        )
      );
    }
    requireOrder(after, { entries, through });
    const requireCut = (db: Database) => {
      guard();
      const { processed } = readCuts(db);
      if (processed !== after) throw new WrongCutError(processed);
    };
    // Nothing is written, so whoever only reads and has asked the peer first does not wait for a write here.
    if (entries.length === 0 && through === after) {
      return this.#look(requireCut);
    }
    const removes = entries.some(({ type }) => type === 'device-removed');
    await this.#store.write(async (db) => {
      const revisions = entries.flatMap((entry): Revision[] =>
        entry.type === 'revision' ? [entry.revision] : []
      );
      const arrivals = await prepareImport(this.#store, db, revisions);
      const edits = entries.flatMap((entry): RefusedEntry[] =>
        entry.type === 'refused' ? [entry] : []
      );
      // Home never sends one, so a Facade has no use for it.
      const refused = this.role === 'home'
        ? await prepareRefused(this.#store, db, edits, revisions)
        : [];
      // And only Home deletes conflicts.
      const cleared = new Map<Entry, PreparedCleared[]>();
      for (const entry of this.role === 'facade' ? entries : []) {
        if (entry.type !== 'cleared') continue;
        cleared.set(entry, await prepareCleared([entry]));
      }
      this.#store.commit(() => {
        requireCut(db);
        const prepared = { arrivals, refused, cleared };
        applyEntries(this.#store, db, entries, prepared, this.#store.clock());
        // A log can have gaps, also at the end of a run.
        noteProcessed(db, [
          ...entries.map(({ at }) => at),
          ...processedUpTo(through, peerRunsOf(db)),
        ]);
        setProcessed(db, through);
      }, { urgent: needsNoRoom(entries) });
    });
    if (removes) this.#store.truncateLog();
  }

  /** Home: refused revisions (9) that the Facade may not know about yet. */
  unreported(): Position[] {
    return this.#look((db) =>
      rows<{ rev: Position }>(
        db,
        'SELECT rev FROM rejected WHERE reported = 0 ORDER BY rev',
      ).map(({ rev }) => rev)
    );
  }

  async reported(revisions: readonly Position[], guard: Guard): Promise<void> {
    if (revisions.length === 0) return;
    await this.#commit(guard, (db) => {
      for (const rev of revisions) {
        run(db, 'UPDATE rejected SET reported = 1 WHERE rev = ?', rev);
      }
    }, true);
  }

  // The beginning of a session (8.4)

  /** Home: the Facade's answer to `hello`. Throws `UnexpectedRollback` when the admin has to say what is true. */
  async greeted(
    theirs: State,
    filled: boolean,
    guard: Guard,
  ): Promise<Greeting> {
    this.#endMerge();
    const store = this.#store;
    const greeting = await store.write((db) => {
      guard();
      const isTwice = this.#goesOnTwice(db, theirs);
      const isNew = isTwice && store.run !== this.#begun;
      // Before the question is stored, because Home goes on saving until the answer. If this fails, the next answer to
      // `hello` tries it again. If the Facade names the new run too, that is no snapshot, and once is enough.
      if (isNew) {
        store.beginRun();
        this.#begun = store.run;
      }
      const found = store.commit(() => {
        dropAside(db);
        return receiveHello(db, theirs, filled, store.clock());
      }, { urgent: true });
      if (found !== null) {
        if (isTwice && !isNew) store.beginRun();
        this.#begun = null;
      }
      return Promise.resolve(found);
    });
    if (greeting === null) throw new UnexpectedRollback();
    if (greeting.newView) this.#store.newView();
    return greeting;
  }

  /** Facade: Home says `hello`. The answer has the peer table of before. */
  async greet(
    theirs: State,
    guard: Guard,
  ): Promise<{ filled: boolean } & State> {
    const store = this.#store;
    const { newView, answer } = await store.write((db) => {
      guard();
      // Before the answer, so that Home hears of the new run.
      if (this.#goesOnTwice(db, theirs)) store.beginRun();
      return Promise.resolve(store.commit(() => {
        dropAside(db);
        const before = stateOf(db, store.clock());
        const back = rolledBack(before, theirs);
        const news = receiveTable(db, theirs.runs);
        const filled = readNode(db).filled === 1;
        return { newView: back || news, answer: { filled, ...before } };
      }, { urgent: true }));
    });
    if (newView) this.#store.newView();
    return answer;
  }

  // The full exchange (8.5)

  all(cursor: string | null): AllPage {
    return this.#look((db) => allPage(db, cursor, this.#limits));
  }

  /** On disk, and without any effect until `takeOver` or `resume`. */
  async putAside(page: AllPage | MergePage, guard: Guard): Promise<void> {
    await this.#commit(guard, (db) => {
      // An honest Facade can have versions of the present run, but none that Home has not made yet.
      if ('refused' in page) {
        const { revisions, refused, removed } = page;
        requireNone(
          refused.map(({ revision }) => revision.rev),
          (at) => isOwn(db, at),
        );
        requireNone(
          [...revisions, ...removed.cleared].map(({ rev }) => rev),
          (at) => isAhead(db, this.#store.run, at),
        );
      }
      putAside(db, page);
    });
  }

  async dropAside(): Promise<void> {
    this.#endMerge();
    if (!this.#look(hasAside)) return;
    await this.#commit(() => {}, dropAside, true);
  }

  /** Home, step 3. Nothing changes when a collection cannot be opened. */
  async takeOver(
    exchange: TakeOver,
    guard: Guard,
  ): Promise<TakenOver | { unrecoverable: Id[] }> {
    const store = this.#store;
    const result = await store.write(async (db) => {
      const plan = await prepareTakeOver(store, db, exchange);
      if (plan.unrecoverable !== null) return plan;
      const taken = store.commit(() => {
        guard();
        return plan.apply();
      });
      this.#endMerge();
      // Within the write, so that nothing later is in this view.
      this.#merging = { ...store.openSnapshot(), home: taken.merged };
      return { taken, removes: plan.removes };
    });
    if ('unrecoverable' in result) return result;
    if (result.removes) store.truncateLog();
    return result.taken;
  }

  /** Home, step 4: what it held when it logged `merged`. */
  *mergePages(): Iterable<MergePage> {
    const merging = this.#merging;
    if (merging === null) throw new Error('nothing to merge');
    try {
      yield* mergePages(merging.db, merging.home, this.#limits);
    } finally {
      if (this.#merging === merging) this.#endMerge();
    }
  }

  #endMerge(): void {
    this.#merging?.close();
    this.#merging = null;
  }

  /**
   * Facade, step 5: everything put aside takes effect at once. `merged` is new in every exchange, so a request that
   * names one that is processed arrives again. It changes nothing, and must not set `processed` back.
   */
  async resume(
    home: Position,
    runs: readonly Run[],
    salt: Bytes,
    guard: Guard,
  ): Promise<void> {
    const store = this.#store;
    const newView = await store.write(async (db) => {
      if (hasProcessed(db, home)) {
        guard();
        return false;
      }
      const apply = await prepareResume(store, db, home, runs);
      return store.commit(() => {
        guard();
        setSalt(db, salt);
        return apply();
      });
    });
    if (newView) store.newView();
    store.truncateLog();
  }

  /** Home, step 5: the Facade answered `resume`. */
  async resumed(runs: readonly Run[], guard: Guard): Promise<void> {
    const newView = await this.#commit(
      guard,
      (db) => resumed(db, runs, this.#store.clock()),
      true,
    );
    if (newView) this.#store.newView();
  }

  // Decisions of the admin, Home only

  /** Agrees to lose collections that cannot be opened (10.1). */
  async giveUp(collections: readonly Id[]): Promise<void> {
    const store = this.#store;
    await store.write(async (db) => {
      const draft = new Draft(store, db);
      for (const id of collections) {
        draft.add({ type: 'collection-removed', id });
      }
      const devices = await changeKeyrings(db, (keyring) => {
        const rest = keyring.collections.filter(({ id }) =>
          !collections.includes(id)
        );
        return rest.length < keyring.collections.length ? rest : null;
      });
      const apply = await prepareAccess(store, db, draft, { devices });
      store.commit(() => {
        for (const id of collections) dropCollection(db, id);
        apply();
      }, { urgent: true });
    });
  }

  /** The log begins now, and this peer has nothing yet. `also` is a part of the same transaction. */
  async pair(
    peer: Peer,
    also: (db: Database) => void = () => {},
  ): Promise<void> {
    await this.#changePeer(peer, (db) => {
      also(db);
      run(db, 'UPDATE revisions SET shared = NULL');
      run(db, 'UPDATE node SET paired = 1');
    });
  }

  /**
   * Without a peer there is no log, and every revision counts as shared (7.4). The next pairing makes a new link key.
   * `also` is a part of the same transaction.
   */
  async unpair(also: (db: Database) => void = () => {}): Promise<void> {
    await this.#changePeer(null, (db) => {
      writeLink(db, 'credential', null);
      also(db);
      run(
        db,
        'UPDATE revisions SET shared = ? WHERE shared IS NULL',
        this.#store.clock(),
      );
      run(db, 'UPDATE node SET paired = 0');
    });
  }

  async #changePeer(
    peer: Peer | null,
    change: (db: Database) => void,
  ): Promise<void> {
    if (this.role !== 'home') throw new Error('only Home changes its peer');
    this.#endMerge();
    await this.#commit(() => {}, (db) => {
      dropAside(db);
      forgetExchange(db);
      run(db, 'DELETE FROM log');
      run(
        db,
        `UPDATE node SET processed = NULL, confirmed = NULL, pruned = seq`,
      );
      writeLink(db, 'peer', peer);
      change(db);
    }, true);
    this.#store.newView();
    // What was heard from the old peer does not count for the new one.
    this.#store.setCatchUp(null);
  }
}

/**
 * Deletions and entries that only take away may use the reserve of a full disk (9), also `cleared`. Otherwise a full
 * Facade could not even learn that a calendar was removed, or get the space of deleted conflicts back.
 */
export function needsNoRoom(entries: readonly Entry[]): boolean {
  return entries.every((entry) => {
    switch (entry.type) {
      case 'revision':
        return entry.revision.kind === 'deleted';
      case 'device':
      case 'refused':
        return false;
      default:
        return true;
    }
  });
}

/** Throws for a page that cannot be a part of one log. */
export function requireOrder(
  after: Cut,
  { entries, through }: Pick<LogPage, 'entries' | 'through'>,
): void {
  let last = seqOf(after);
  for (const entry of entries) {
    const seq = seqOf(entry.at);
    const own = !('revision' in entry) || entry.revision.rev === entry.at;
    if (seq <= last || !own) throw new TypeError('malformed page');
    last = seq;
  }
  if (seqOf(through) < last) throw new TypeError('malformed page');
}
