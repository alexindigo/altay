// The end of a pairing on the Facade. It has nothing that is worth keeping without its Home, so it starts again
// as a new one, with a new key and an empty database (Home-Facade API, amendment 8).
import { openReader, row } from '#altay/store/database.ts';
import {
  claim,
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

/**
 * The database and its write-ahead log belong together. Nothing is removed before both have their second name, so after
 * a stop at any moment they are together under the old name or the new one, and the next try goes on.
 */
function putAside(database: string, data: string, now: number): string {
  const kept = nameBeside(data, 'unpair', now);
  try {
    for (const end of ['', '-wal']) {
      if (exists(database + end)) giveName(database + end, kept + end);
    }
    flush(data);
  } catch {
    removeDatabase(kept);
    throw new StartError(
      'not-kept',
      'This data could not be read, and there is no room to keep it. Nothing was removed.',
    );
  }
  removeDatabase(database);
  return kept;
}

/** A second name for the same file, or a copy where a file cannot have two. */
function giveName(from: string, to: string): void {
  try {
    Deno.linkSync(from, to);
  } catch {
    if (!claim(to)) throw new Error('the name is taken');
    Deno.copyFileSync(from, to);
    Deno.chmodSync(to, 0o600);
    flush(to);
  }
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
