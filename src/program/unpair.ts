// The end of a pairing on the Facade. It has nothing that is worth keeping without its Home, so it starts again
// as a new one, with a new key and an empty database (Home-Facade API, amendment 8).
import { openReader, row } from '#altay/store/database.ts';
import { exists, flush, removeDatabase, removeFile } from './database-files.ts';
import { DataFolder } from './data-folder.ts';
import { StartError } from './start-error.ts';

export function forgetHome(data: string): void {
  using folder = DataFolder.open(data);
  const { database } = folder;
  if (!exists(database)) {
    throw new StartError('no-database', 'There is nothing to remove.');
  }
  if (roleIn(database) === 'home') {
    throw new StartError(
      'not-facade',
      'This is the data of a Home. Nothing was removed.',
    );
  }
  removeDatabase(database);
  removeFile(`${database}-reserve`);
  flush(data);
}

/** `null` for a damaged database, which a Facade has no use for either. */
function roleIn(database: string): string | null {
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
