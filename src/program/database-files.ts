// The files of a database, as files. SQLite keeps two more beside each.
import { join } from '@std/path';
import type { Database } from '#altay/store/database.ts';
import { localTime } from './log.ts';

/** For `using`. */
export function closing(db: Database): Disposable & { db: Database } {
  return { db, [Symbol.dispose]: () => db.close() };
}

export function exists(path: string): boolean {
  try {
    Deno.lstatSync(path);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

export function removeFile(path: string): void {
  if (exists(path)) Deno.removeSync(path);
}

export function removeDatabase(path: string): void {
  for (const end of ['', '-wal', '-shm']) removeFile(path + end);
}

/** Returns when the file, or the names in the folder, are on disk. */
export function flush(path: string): void {
  using file = Deno.openSync(path);
  file.syncSync();
}

/** Creates an empty file for its owner only. False when there is something with that name. */
export function claim(path: string): boolean {
  try {
    Deno.openSync(path, { write: true, createNew: true, mode: 0o600 }).close();
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.AlreadyExists) return false;
    throw error;
  }
}

/** A name in the data folder for a database that has to give way. Nothing there has it, or belongs to it. */
export function nameBeside(data: string, reason: string, now: number): string {
  const time = localTime(new Date(now)).slice(0, 19).replace(/\D/g, '');
  for (let n = 1;; n++) {
    const end = n === 1 ? '' : `-${n}`;
    const path = join(data, `before-${reason}-${time}${end}.sqlite`);
    if (!['', '-wal', '-shm'].some((more) => exists(path + more))) return path;
  }
}
