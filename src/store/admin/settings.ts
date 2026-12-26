// What the admin has set in the pages.
import { invalid } from '#altay/admin/refusal.ts';
import { DEFAULT_CONFLICT_DAYS, type Settings } from '#altay/admin/types.ts';
import { clearConflictsBefore } from '../cleared.ts';
import { type Database, row, run } from '../database.ts';
import { deleteRefusedBefore } from '../refused.ts';
import type { Store } from '../store.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export function readSettings(db: Database): Settings {
  const found = row<Settings>(
    db,
    'SELECT conflict_days AS conflictDays FROM settings',
  );
  return { conflictDays: found?.conflictDays ?? DEFAULT_CONFLICT_DAYS };
}

export async function changeSettings(
  store: Store,
  { conflictDays }: Settings,
): Promise<void> {
  // The day of deletion must still be a date.
  const last = new Date(deletedAt(store.clock(), { conflictDays }));
  const isDays = Number.isSafeInteger(conflictDays) && conflictDays >= 1 &&
    !Number.isNaN(last.getTime());
  if (!isDays) throw invalid('conflictDays');
  await store.write((db) => {
    const save = 'INSERT OR REPLACE INTO settings VALUES (1, ?)';
    store.commit(() => run(db, save, conflictDays));
    return Promise.resolve();
  });
}

/** `since`: when Home learned of it. */
export function deletedAt(since: number, { conflictDays }: Settings): number {
  return since + conflictDays * DAY_MS;
}

/** Part of the usual clean-up, on Home. What is deleted here is in no list and in no history. */
export function deleteOldConflicts(
  store: Store,
  db: Database,
  now: number,
): void {
  const { conflictDays } = readSettings(db);
  const limit = now - conflictDays * DAY_MS;
  deleteRefusedBefore(db, limit);
  clearConflictsBefore(store, db, limit);
}
