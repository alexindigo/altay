// When devices and browsers last asked Home for something, or devices the Facade. It is kept in memory and stored together
// with the next change that has to be written anyway, or when the store closes: who only reads never waits for the disk,
// and does not wake it. After a crash the times since the last change are lost. They are only for people to read.
//
// The first time of a device is more than that: it says that its password is in use. So it is on the disk before the
// device gets in, with one small write in its whole life (`Store.storeFirstUse`).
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

/**
 * When a device was used at the Facade, to the minute, by the clock of this node. `difference`: how much the other clock
 * is ahead. `null` for a time that cannot be true. Less than a minute ahead of now is only as exact as these times are.
 */
export function timeOfUse(
  said: number,
  difference: number,
  now: number,
): number | null {
  const time = said - difference;
  if (time < 0 || time > now + USE_STEP_MS) return null;
  // The difference is never known to the millisecond, and must not make 10:42 a moment before it.
  return Math.min(Math.round(time / USE_STEP_MS) * USE_STEP_MS, now);
}

/** Part of a transaction. `false`: the device has been removed meanwhile. */
export function storeFirst(db: Database, id: Id, now: number): boolean {
  const first =
    'UPDATE device_details SET seen = ? WHERE device = ? AND seen IS NULL';
  // Another request of the same device may have been faster.
  return run(db, first, now, id) === 1 ||
    row(db, 'SELECT 1 FROM device_details WHERE device = ?', id) !== undefined;
}

/** `last`: also what is only in memory. */
function findDevice(
  db: Database,
  id: Id,
): { seen: number | null; last: number | null } | undefined {
  return row(
    db,
    `SELECT seen, last_use(device, seen) AS last FROM device_details
     WHERE device = ?`,
    id,
  );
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

  /**
   * `false` when it is the first time, which is not noted here but has to be stored at once. Does nothing for a device
   * that the pages do not manage.
   */
  noteDevice(db: Database, id: Id, now: number): boolean {
    const found = findDevice(db, id);
    if (found === undefined) return true;
    if (found.seen === null) return false;
    this.#note('device', id, found.last, now);
    return true;
  }

  /** The same for a use at the Facade, of which this node only hears. The later time counts. */
  noteAway(db: Database, id: Id, time: number, now: number): boolean {
    const found = findDevice(db, id);
    if (found === undefined) return true;
    const { seen, last } = found;
    if (seen === null || last === null) return false;
    if (time > last || last > now) {
      this.#times.set(id, { kind: 'device', time });
    }
    return true;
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
