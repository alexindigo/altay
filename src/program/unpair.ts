// The end of a pairing on the Facade. It has nothing that is worth keeping without its Home, so it starts again
// as a new one, with a new key and an empty database (Home-Facade API, amendment 8).
import { openReader, row } from '#altay/store/database.ts';
import {
  exists,
  flush,
  nameBeside,
  removeDatabase,
  removeFile,
} from './database-files.ts';
import { DataFolder } from './data-folder.ts';
import { StartError } from './start-error.ts';

/**
 * Removes only what says that it is a Facade. Everything else may be a Home that is damaged, so it is put aside.
 * Returns where that is, or `null` when nothing is left.
 */
export function forgetHome(data: string, now = Date.now()): string | null {
  using folder = DataFolder.open(data);
  const { database } = folder;
  if (!exists(database)) {
    throw new StartError('no-database', 'There is nothing to remove.');
  }
  const role = roleIn(database);
  if (role === 'home') {
    throw new StartError(
      'not-facade',
      'This is the data of a Home. Nothing was removed.',
    );
  }
  const kept = role === 'facade' ? null : putAside(database, data, now);
  if (kept === null) removeDatabase(database);
  removeFile(`${database}-reserve`);
  flush(data);
  return kept;
}

/** The write-ahead log goes first: the next database would throw it away. */
function putAside(database: string, data: string, now: number): string {
  const kept = nameBeside(data, 'unpair', now);
  for (const end of ['-wal', '']) {
    if (exists(database + end)) Deno.renameSync(database + end, kept + end);
  }
  removeFile(`${database}-shm`);
  return kept;
}

/** `null` when the database cannot be read, or does not say it. */
function roleIn(database: string): string | null {
  // SQLite would remove the write-ahead log of an empty file.
  if (Deno.statSync(database).size === 0) return null;
  try {
    const db = openReader(database);
    try {
      return row<{ role: string }>(db, 'SELECT role FROM node')?.role ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}
