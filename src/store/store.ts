// The store of one node: one write at a time, and reads that never wait for it.
import type { Id } from '#altay/contract/ids.ts';
import { type Bytes, randomBytes } from '#altay/crypto/bytes.ts';
import { newId } from '#altay/crypto/ids.ts';
import { SALT_BYTES } from '#altay/crypto/scrypt.ts';
import { type Costs, Logins } from '#altay/login/logins.ts';
import type { DeviceUse } from '#altay/net/link-calls.ts';
import { type CatchUp, CatchUps } from './catch-up.ts';
import { CleanedNames } from './cleaned-names.ts';
import {
  createFile,
  type Database,
  isConstraint,
  isFull,
  migrate,
  openReader,
  openWriter,
  row,
  run,
  transaction,
} from './database.ts';
import { LastUse, storeFirst, timeOfUse } from './last-use.ts';
import {
  createNode,
  currentRun,
  hasAhead,
  readNode,
  type Role,
  saltOf,
  setSalt,
  startRun,
} from './log.ts';
import { safely } from './report.ts';
import { type Reserve, ReserveFile } from './reserve.ts';
import { MIGRATIONS } from './schema.ts';
import { UsesHere } from './uses-here.ts';

export type StoreOptions = {
  path: string;
  role: Role;
  clock?: () => number;
  /** Space for deletions on a full disk. `null` keeps none. */
  reserve?: Reserve | null;
  catchUpLimit?: number;
  /** Only tests use cheaper derivations of passwords, and a salt that several stores share. */
  logins?: { costs: Costs; salt: Bytes };
  /** Told about a listener that failed. The write itself has succeeded. */
  report?: (error: unknown) => void;
};

/** No room for an ordinary write: what is left is for deletions. */
export class StorageFullError extends Error {
  override name = 'StorageFullError';
  constructor() {
    super('storage is full');
  }
}

const MAX_IDLE_READERS = 4;

export class Store {
  readonly role: Role;
  readonly clock: () => number;
  readonly catchUps: CatchUps;
  readonly lastUse = new LastUse();
  /** Only a Facade has any. */
  readonly usesHere = new UsesHere();
  readonly cleanedNames = new CleanedNames();
  readonly logins: Logins;
  readonly #path: string;
  readonly #db: Database;
  readonly #reserve: Reserve;
  readonly #idle: Database[] = [];
  #run: Id = newId();
  #view: Id = newId();
  #last: Promise<unknown> = Promise.resolve();
  #writing = false;
  #closed = false;
  #closing: Promise<void> | null = null;
  /** Snapshots that somebody reads. */
  #open = 0;
  #truncate = true;
  /** Something could not be written, and since then nobody has seen that there is room. */
  #wasFull = false;
  readonly #listeners = new Set<() => void>();
  readonly #report: (error: unknown) => void;

  /** Creates or opens the database, and begins a new run before anything is answered. */
  constructor(options: StoreOptions) {
    const { path, role, clock = Date.now } = options;
    this.role = role;
    this.clock = clock;
    this.logins = new Logins(clock, options.logins?.costs);
    this.#path = path;
    this.#report = safely(options.report);
    const bytes = options.reserve === null ? 0 : undefined;
    this.#reserve = options.reserve ??
      new ReserveFile(`${path}-reserve`, bytes);
    createFile(path);
    this.#db = this.#makingRoom(() => openWriter(path));
    try {
      this.lastUse.connect(this.#db);
      migrate(this.#db, MIGRATIONS, clock());
      this.#makingRoom(() =>
        transaction(this.#db, () => this.#begin(options.logins?.salt))
      );
    } catch (error) {
      this.#db.close();
      throw error;
    }
    this.catchUps = new CatchUps({
      isPaired: () => readNode(this.#db).paired === 1,
      clock,
      limit: options.catchUpLimit,
    });
    if (!this.#reserve.refill()) this.#wasFull = true;
    this.#tryTruncate();
  }

  #begin(salt: Bytes = randomBytes(SALT_BYTES)): void {
    if (row(this.#db, 'SELECT 1 FROM node') === undefined) {
      createNode(this.#db, newId(), this.role);
    }
    if (readNode(this.#db).role !== this.role) {
      throw new Error('the database belongs to the other role');
    }
    if (this.role === 'home' && saltOf(this.#db) === null) {
      setSalt(this.#db, salt);
    }
    startRun(this.#db, this.run);
  }

  /** Changes only within a write, and then as with a restart. */
  get run(): Id {
    return this.#run;
  }

  /**
   * Within a write, outside of `commit`: what a restart would do, because somebody has positions that this run has not
   * reached yet. They stay theirs, and the next ones here are new.
   */
  beginRun(): void {
    if (!this.#writing) throw new Error('not in a write');
    const next = newId();
    this.#makingRoom(() =>
      transaction(this.#db, () => {
        this.#requireRun();
        startRun(this.#db, next);
      })
    );
    this.#run = next;
    this.cleanedNames.forget();
    this.newView();
    this.#tell();
  }

  /** Tokens given out under another view are refused (section 3). */
  get view(): Id {
    return this.#view;
  }

  newView(): void {
    this.#view = newId();
  }

  setCatchUp(run: CatchUp | null): void {
    this.catchUps.set(run);
  }

  /**
   * One write at a time, for the whole node. What `work` reads stays true until it ends, also while
   * it seals. It changes the database only through `commit`, once.
   */
  write<T>(work: (db: Database) => Promise<T>): Promise<T> {
    const turn = this.#last.then(async () => {
      if (this.#closed) throw new Error('the store is closed');
      this.#writing = true;
      try {
        // Before anything in this write gets a position.
        if (this.cleanedNames.isFull) this.beginRun();
        return await work(this.#db);
      } finally {
        this.#writing = false;
      }
    });
    this.#last = turn.catch(() => {});
    return turn;
  }

  /**
   * All of `change` or nothing. `change` can be called again, so it must only depend on the database.
   * `urgent` is for deletions, entries of the log itself and clean-up: they may use the reserve.
   */
  commit<T>(change: () => T, { urgent = false } = {}): T {
    if (!this.#writing) throw new Error('not in a write');
    let result: T;
    try {
      // Not with the urgent ones: the reserve is not for this.
      result = urgent
        ? this.#transact(change, urgent)
        : this.#withLastUse(change);
    } catch (error) {
      if (isConstraint(error)) this.#leaveTaken();
      throw error;
    }
    this.#tell();
    return result;
  }

  #withLastUse<T>(change: () => T): T {
    const result = this.#transact(() => {
      const result = change();
      this.lastUse.store(this.#db);
      return result;
    }, false);
    this.lastUse.stored();
    return result;
  }

  /** A write needed a position that is taken. The next ones must not fail in the same way. */
  #leaveTaken(): void {
    try {
      if (hasAhead(this.#db, this.run)) this.beginRun();
    } catch (error) {
      this.#report(error);
    }
  }

  /** The change is on disk. Whatever a listener does, the write has succeeded. */
  #tell(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch (error) {
        this.#report(error);
      }
    }
  }

  /**
   * At once, also while another write prepares. Only for what no other write relies on before its `commit`, and never
   * for the log.
   */
  commitNow<T>(change: (db: Database) => T): T {
    if (this.#closed) throw new Error('the store is closed');
    return this.#transact(() => change(this.#db), false);
  }

  /**
   * On the disk when this returns, and `false` for a device that was removed meanwhile. It does not wait for the turn of
   * another write. If the disk stands still, everybody waits until it goes on, as for each change (SQLite writes in
   * this thread), but only this once for each device. Throws `StorageFullError`.
   */
  storeFirstUse(id: Id): boolean {
    return this.commitNow((db) => storeFirst(db, id, this.clock()));
  }

  /**
   * Home: when devices were used at the Facade, whose clock said `theirNow` when it told this. First times are on the
   * disk when this returns, all in one small write. What cannot be true and who is not known here is left out. Throws
   * `StorageFullError`, and then the same can be noted again.
   */
  noteUsesAway(uses: readonly DeviceUse[], theirNow: number): void {
    const now = this.clock();
    const difference = theirNow - now;
    const first = this.look((db) =>
      uses.flatMap(({ device, time: said }) => {
        const time = timeOfUse(said, difference, now);
        const isNoted = time === null ||
          this.lastUse.noteAway(db, device, time, now);
        return isNoted ? [] : [{ device, time }];
      })
    );
    if (first.length === 0) return;
    this.commitNow((db) => {
      for (const { device, time } of first) storeFirst(db, device, time);
    });
  }

  /** Nothing new can be saved, only deleted. The disk is asked again until there is room. */
  isFull(): boolean {
    if (this.#wasFull && this.#reserve.hasRoom()) this.#wasFull = false;
    return this.#wasFull;
  }

  #refuse(): StorageFullError {
    this.#wasFull = true;
    return new StorageFullError();
  }

  /** `listener` is called after every commit of a write. Returns how to stop that. */
  onCommit(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #transact<T>(change: () => T, urgent: boolean): T {
    if (!urgent && !this.#reserve.refill()) throw this.#refuse();
    const attempt = () =>
      transaction(this.#db, () => {
        this.#requireRun();
        return change();
      });
    if (urgent) return this.#makingRoom(attempt);
    try {
      return attempt();
    } catch (error) {
      throw isFull(error) ? this.#refuse() : error;
    }
  }

  /** Another process that opened the database may have taken over. */
  #requireRun(): void {
    if (currentRun(this.#db) !== this.run) throw new Error('replaced');
  }

  /** Repeats `work` with more and more of the reserve while the disk is full. */
  #makingRoom<T>(work: () => T): T {
    while (true) {
      try {
        return work();
      } catch (error) {
        if (!isFull(error)) throw error;
        this.#wasFull = true;
        if (!this.#reserve.release()) throw this.#refuse();
      }
    }
  }

  /** Removes what was deleted from the write-ahead log, as soon as nobody reads an older view. */
  truncateLog(): void {
    this.#truncate = true;
    this.#tryTruncate();
  }

  #tryTruncate(): void {
    if (!this.#truncate || this.#open > 0 || this.#closed) return;
    // Another process that reads must not hold up this one.
    row(this.#db, 'PRAGMA busy_timeout = 0');
    try {
      const done = row<{ busy: number }>(
        this.#db,
        'PRAGMA wal_checkpoint(TRUNCATE)',
      );
      this.#truncate = done?.busy !== 0;
    } catch {
      // Tried again when the next reader ends.
    } finally {
      row(this.#db, 'PRAGMA busy_timeout = 5000');
    }
  }

  /** One consistent view, however long `work` takes and whatever is written meanwhile. */
  async read<T>(work: (db: Database) => Promise<T>): Promise<T> {
    const snapshot = this.openSnapshot();
    try {
      return await work(snapshot.db);
    } finally {
      snapshot.close();
    }
  }

  /** A short read without keys. Nothing else can happen until it returns. */
  look<T>(work: (db: Database) => T): T {
    const { db, close } = this.openSnapshot();
    try {
      return work(db);
    } finally {
      close();
    }
  }

  /** For reads that outlive one call. The caller must close it. */
  openSnapshot(): { db: Database; close: () => void } {
    if (this.#closed) throw new Error('the store is closed');
    const db = this.#idle.pop() ?? this.#newReader();
    closingOnError(db, () => {
      run(db, 'BEGIN');
      readNode(db); // SQLite fixes the view at the first read.
    });
    let open = true;
    this.#open++;
    return {
      db,
      close: () => {
        if (!open) return;
        open = false;
        this.#open--;
        closingOnError(db, () => run(db, 'COMMIT'));
        if (this.#closed || this.#idle.length >= MAX_IDLE_READERS) db.close();
        else this.#idle.push(db);
        this.#tryTruncate();
      },
    };
  }

  #newReader(): Database {
    const db = openReader(this.#path);
    closingOnError(db, () => this.lastUse.connect(db));
    return db;
  }

  /** Takes no new work, and waits for the writes that have begun. Every call waits for the same end. */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#closed = true;
    await this.#last;
    this.#storeLastUse();
    for (const db of this.#idle.splice(0)) db.close();
    this.#db.close();
  }

  #storeLastUse(): void {
    if (this.lastUse.isEmpty) return;
    try {
      this.#withLastUse(() => {});
    } catch {
      // A full disk, or another process has taken over. The times are not worth a failure.
    }
  }
}

/** A reader that failed is in an unknown state: nobody may use it again. */
function closingOnError(db: Database, work: () => void): void {
  try {
    work();
  } catch (error) {
    db.close();
    throw error;
  }
}
