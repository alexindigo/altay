// Data that a newer Altay has used. An older one must not even begin with it.
import { type Database, isNewer, openReader } from '#altay/store/database.ts';
import type { Role } from '#altay/store/log.ts';
import { MIGRATIONS } from '#altay/store/schema.ts';
import { closing, exists } from './database-files.ts';
import { StartError } from './start-error.ts';

const WAY_BACK: Record<Role, string> = {
  home: 'restore a backup that was made with this version or an older one',
  facade: 'end the pairing with altay unpair --yes, and pair this server again',
};

export function refuseNewer(db: Database, role: Role): void {
  if (!isNewer(db, MIGRATIONS)) return;
  throw new StartError(
    'newer-data',
    `A newer Altay has used this data, and this version cannot read it. Nothing was changed. Use the newer version again, or ${
      WAY_BACK[role]
    }.`,
  );
}

/** Before anything opens the file for writing. */
export function refuseNewerFile(path: string, role: Role): void {
  if (!exists(path) || Deno.statSync(path).size === 0) return;
  try {
    using opened = closing(openReader(path));
    refuseNewer(opened.db, role);
  } catch (error) {
    // Whatever else is wrong with it, whoever opens it next finds that too, and knows better what it means.
    if (error instanceof StartError) throw error;
  }
}
