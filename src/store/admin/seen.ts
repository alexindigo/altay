// When a device last asked Home for something. To the minute, so that syncing does not mean writing.
import type { Id } from '#altay/contract/ids.ts';
import { type Database, row, run } from '../database.ts';
import { StorageFullError, type Store } from '../store.ts';

export const SEEN_STEP_MS = 60_000;

/** False also for a device that the pages do not manage. */
export function isSeenDue(db: Database, device: Id, now: number): boolean {
  return row(
    db,
    `SELECT 1 FROM device_details
     WHERE device = ? AND (seen IS NULL OR seen <= ? OR seen > ?)`,
    device,
    now - SEEN_STEP_MS,
    now,
  ) !== undefined;
}

/** Waits for its turn to write. A full disk is no reason to fail: the time is only for people to read. */
export async function noteSeen(store: Store, device: Id): Promise<void> {
  try {
    await store.write((db) => {
      const now = store.clock();
      // Another request of the same device may have been faster.
      if (isSeenDue(db, device, now)) {
        const update = 'UPDATE device_details SET seen = ? WHERE device = ?';
        store.commit(() => run(db, update, now, device));
      }
      return Promise.resolve();
    });
  } catch (error) {
    if (!(error instanceof StorageFullError)) throw error;
  }
}
