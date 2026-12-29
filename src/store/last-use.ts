// When devices and browsers last asked Home for something. It is kept in memory and stored together with the next change
// that has to be written anyway, or when the store closes: who only reads never waits for the disk, and does not wake it.
// After a crash the times since the last change are lost. They are only for people to read.
import type { Id } from '#altay/contract/ids.ts';
import { type Database, row, run } from './database.ts';

/** The times are exact to a minute, so that syncing often does not make changes larger. */
export const USE_STEP_MS = 60_000;

const STORE = {
  device: 'UPDATE device_details SET seen = ? WHERE device = ?',
  session: 'UPDATE sessions SET used = ? WHERE id = ?',
};
type Kind = keyof typeof STORE;

/** `last`: the time that is known. One from the future comes from a clock that was set back since then. */
export function isUseDue(last: number | null, now: number): boolean {
  return last === null || last <= now - USE_STEP_MS || last > now;
}

export class LastUse {
  readonly #times = new Map<Id, { kind: Kind; time: number }>();

  /** From now on, SQL in `db` can say `last_use(id, stored)`: the latest time, wherever it is. */
  connect(db: Database): void {
    db.function(
      'last_use',
      (id, stored) => this.#times.get(id as Id)?.time ?? stored,
    );
  }

  /** Does nothing for a device that the pages do not manage. */
  noteDevice(db: Database, id: Id, now: number): void {
    const found = row<{ last: number | null }>(
      db,
      'SELECT last_use(device, seen) AS last FROM device_details WHERE device = ?',
      id,
    );
    if (found !== undefined) this.#note('device', id, found.last, now);
  }

  noteSession(id: Id, last: number, now: number): void {
    this.#note('session', id, last, now);
  }

  #note(kind: Kind, id: Id, last: number | null, now: number): void {
    if (isUseDue(last, now)) this.#times.set(id, { kind, time: now });
  }

  get isEmpty(): boolean {
    return this.#times.size === 0;
  }

  /** Part of a transaction, which can still fail. What is removed meanwhile has no row any more. */
  store(db: Database): void {
    for (const [id, { kind, time }] of this.#times) {
      run(db, STORE[kind], time, id);
    }
  }

  /** The transaction is on disk. */
  stored(): void {
    this.#times.clear();
  }
}
