// Backup and restore of Home, as one file. A backup has the keys of the whole family in it.
import { backup } from 'node:sqlite';
import { dirname, join } from '@std/path';
import {
  createFile,
  type Database,
  isFull,
  migrate,
  openReader,
  openWriter,
  row,
  transaction,
} from '#altay/store/database.ts';
import { markRestored } from '#altay/store/admin/restores.ts';
import { MIGRATIONS } from '#altay/store/schema.ts';
import { exists, flush, removeDatabase, removeFile } from './database-files.ts';
import { databaseIn, DataFolder } from './data-folder.ts';
import { localTime } from './log.ts';
import { StartError } from './start-error.ts';

/** Copies the database while Home may be running. The file appears only when it is complete. */
export async function backUp(
  data: string,
  file: string,
  now = Date.now(),
): Promise<void> {
  const database = databaseIn(data);
  if (!exists(database)) {
    throw new StartError('no-database', 'There is no Altay data to back up.');
  }
  if (exists(file)) {
    throw new StartError('file-exists', 'The backup file exists already.');
  }
  const unfinished = `${file}.unfinished`;
  explained(() => {
    removeFile(unfinished);
    createFile(unfinished);
  }, 'The backup file cannot be written there.');
  try {
    await copy(database, unfinished);
    prepare(unfinished, now);
    flush(unfinished);
    Deno.renameSync(unfinished, file);
    flush(dirname(file));
  } catch (error) {
    removeFile(unfinished);
    if (!isFull(error)) throw error;
    throw new StartError('disk-full', 'There is not enough space.');
  }
}

/** More pages than a database can have. */
const ALL = 2 ** 31 - 1;

/**
 * One consistent state, whatever is written meanwhile: all pages are read in one step. `VACUUM INTO` would do
 * the same, but Deno allows it only to programs with every permission.
 */
async function copy(database: string, file: string): Promise<void> {
  using source = closing(openReader(database));
  requireHome(source.db);
  await backup(source.db, file, { rate: ALL });
}

/**
 * Whoever puts this file back, and however, Home then knows that it was restored and from when. The admin is
 * asked to look at the devices and at who may see what.
 */
function prepare(file: string, now: number): void {
  using copied = closing(openWriter(file));
  migrate(copied.db, MIGRATIONS, now);
  transaction(copied.db, () => markRestored(copied.db, now));
  requireWhole(copied.db);
}

/**
 * Replaces the data of a Home that is not running. Returns where the data from before is now, or `null` when
 * there was none. If this stops half-way, the old data is still in use.
 */
export function restore(
  data: string,
  file: string,
  now = Date.now(),
): string | null {
  using folder = DataFolder.open(data);
  const { database } = folder;
  const next = `${database}-restoring`;
  removeDatabase(next);
  try {
    explained(
      () => copyFiles(file, next),
      'The backup file cannot be read, or there is not enough space.',
    );
    check(next);
    markNext(next, now);
    finishLog(next);
    flush(next);
    const old = exists(database) ? putAside(database, data, now) : null;
    Deno.renameSync(next, database);
    flush(data);
    return old;
  } finally {
    removeDatabase(next);
  }
}

/** A plain copy of a database was not marked as a backup, so nobody knows when it was made. */
function markNext(file: string, now: number): void {
  using opened = closing(openWriter(file));
  const { db } = opened;
  migrate(db, MIGRATIONS, now);
  const made = row<{ backup: number | null }>(
    db,
    'SELECT backup FROM restores',
  );
  transaction(db, () => markRestored(db, made?.backup ?? null));
}

/** Refuses what is not a whole backup of a Home that this Altay understands. */
function check(file: string): void {
  let known: boolean;
  try {
    using opened = closing(openWriter(file));
    requireWhole(opened.db);
    requireHome(opened.db);
    known = row(
      opened.db,
      'SELECT 1 FROM migrations WHERE id > ?',
      Math.max(...MIGRATIONS.map(({ id }) => id)),
    ) === undefined;
  } catch (error) {
    if (error instanceof StartError) throw error;
    throw new StartError('no-backup', 'This file is not a backup of Altay.');
  }
  if (!known) {
    throw new StartError(
      'newer-backup',
      'This backup was made by a newer Altay. Update this one first.',
    );
  }
}

function requireWhole(db: Database): void {
  const found = row<{ integrity_check: string }>(db, 'PRAGMA integrity_check');
  if (found?.integrity_check !== 'ok') {
    throw new StartError('damaged', 'The data is damaged.');
  }
}

function requireHome(db: Database): void {
  if (row<{ role: string }>(db, 'SELECT role FROM node')?.role === 'home') {
    return;
  }
  throw new StartError(
    'not-home',
    'Only a Home has backups. A Facade gets its data from Home: pair a new one instead.',
  );
}

/**
 * Copies the present data before anything opens it: with a damaged database, SQLite may throw the write-ahead log
 * away. The database itself stays whole until the restored one takes its place.
 */
function putAside(database: string, data: string, now: number): string {
  const time = localTime(new Date(now)).slice(0, 19).replace(/\D/g, '');
  const old = join(data, `before-restore-${time}.sqlite`);
  try {
    copyFiles(database, old);
  } catch {
    removeDatabase(old);
    throw new StartError('disk-full', 'There is not enough space.');
  }
  finishLog(database);
  // Only a damaged database still has these. They must not meet the restored one.
  for (const end of ['-wal', '-shm']) removeFile(database + end);
  return old;
}

/** With the write-ahead log, if there is one: it has the latest changes. */
function copyFiles(from: string, to: string): void {
  for (const end of ['', '-wal']) {
    if (end !== '' && !exists(from + end)) continue;
    createFile(to + end);
    Deno.copyFileSync(from + end, to + end);
    Deno.chmodSync(to + end, 0o600);
    flush(to + end);
  }
}

/** Closing the last connection puts the write-ahead log into the database. */
function finishLog(database: string): void {
  try {
    using opened = closing(openWriter(database));
    row(opened.db, 'PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // It is damaged, which may be the reason for the restore.
  }
}

function closing(db: Database): Disposable & { db: Database } {
  return { db, [Symbol.dispose]: () => db.close() };
}

function explained(work: () => void, help: string): void {
  try {
    work();
  } catch {
    throw new StartError('file', help);
  }
}
