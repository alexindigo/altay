// A new web password without the old one, for whoever may change the data folder. It also works while Altay runs: the
// database allows one more writer, and Altay looks at the password and the sessions at each request.
import { Passwords } from '#altay/admin/passwords.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import { cleanPassword, foldUsername } from '#altay/admin/values.ts';
import { personByUsername } from '#altay/store/admin/household.ts';
import { replacePassword } from '#altay/store/admin/people.ts';
import {
  type Database,
  isFull,
  openReader,
  openWriter,
  transaction,
} from '#altay/store/database.ts';
import { closing, exists } from './database-files.ts';
import { databaseIn } from './data-folder.ts';
import { refuseNewer } from './newer-data.ts';
import { StartError } from './start-error.ts';

const SQLITE_READONLY = 8;
const SQLITE_CANTOPEN = 14;

/** `ask` is called only when there is such a person. */
export async function giveNewPassword(
  data: string,
  username: string,
  ask: () => Promise<string>,
  passwords: Passwords = new Passwords(),
): Promise<void> {
  const database = databaseIn(data);
  const name = foldUsername(username.trim());
  const id = within(() => {
    // Opening it would make a new one.
    if (!exists(database)) {
      throw new StartError(
        'no-database',
        'There is no Altay data in this folder (ALTAY_DATA).',
      );
    }
    using opened = closing(openReader(database));
    refuseNewer(opened.db, 'home');
    return findPerson(opened.db, name);
  });
  const hash = await passwords.hash(usable(await ask()));
  within(() => {
    using opened = closing(openWriter(database));
    const { db } = opened;
    transaction(db, () => {
      // Somebody else can have the name by now.
      if (findPerson(db, name) !== id) throw nobody();
      replacePassword(db, id, hash);
    });
  });
}

function findPerson(db: Database, name: string): string {
  const person = personByUsername(db, name);
  if (person === undefined) throw nobody();
  return person.id;
}

function nobody(): StartError {
  return new StartError(
    'no-person',
    'Nobody has this username. It is the one for signing in to the pages of Home.',
  );
}

function usable(typed: string): string {
  try {
    return cleanPassword(typed, 'password');
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    throw new StartError(
      'bad-password',
      'This password cannot be used: it is empty or too long. Nothing was changed.',
    );
  }
}

/** Says in words what the operator can put right. */
function within<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (isFull(error)) {
      throw new StartError('disk-full', 'There is not enough space.');
    }
    if (!isForbidden(error)) throw error;
    throw new StartError(
      'not-allowed',
      'This user may not change the data of Altay. Run the command as the user that runs Altay.',
    );
  }
}

function isForbidden(error: unknown): boolean {
  if (error instanceof Deno.errors.PermissionDenied) return true;
  const { code, errcode } = (error ?? {}) as {
    code?: unknown;
    errcode?: number;
  };
  // A file that cannot be opened at all has no number. The kind of an error is in its lowest byte.
  return code === 'ERR_SQLITE_ERROR' &&
    [SQLITE_READONLY, SQLITE_CANTOPEN].includes(
      (errcode ?? SQLITE_CANTOPEN) & 0xff,
    );
}
