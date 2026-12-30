// Backup and restore of Home, as one file. A backup has the keys of the whole family in it.
import { backup } from 'node:sqlite';
import { basename, dirname } from '@std/path';
import {
  type Database,
  isDamaged,
  isFull,
  isNewer,
  migrate,
  openReader,
  openWriter,
  row,
  transaction,
} from '#altay/store/database.ts';
import { markRestored } from '#altay/store/admin/restores.ts';
import { MIGRATIONS } from '#altay/store/schema.ts';
import {
  claim,
  closing,
  exists,
  flush,
  nameBeside,
  removeDatabase,
  removeFile,
} from './database-files.ts';
import { databaseIn, DataFolder } from './data-folder.ts';
import { refuseNewer } from './newer-data.ts';
import { StartError } from './start-error.ts';

/** The names in the data folder that Altay uses itself, and would write over or remove. */
const OWN_NAMES = /^altay\.(sqlite.*|lock|toml)$/;

/**
 * Copies the database while Home may be running. The file appears only when it is complete and on disk, and never
 * takes the place of another one, also not of a second backup at the same time.
 */
export async function backUp(
  data: string,
  file: string,
  now = Date.now(),
): Promise<void> {
  const database = databaseIn(data);
  if (!exists(database)) {
    throw new StartError('no-database', 'There is no Altay data to back up.');
  }
  if (isIn(data, file) && OWN_NAMES.test(basename(file))) {
    throw new StartError(
      'own-name',
      'Altay uses this name itself. Choose another one for the backup.',
    );
  }
  if (exists(file)) throw fileExists();
  const unfinished = `${file}.${crypto.randomUUID().slice(0, 8)}.unfinished`;
  explained(
    () => void claim(unfinished),
    'The backup file cannot be written there.',
  );
  try {
    await copy(database, unfinished);
    prepare(unfinished, now);
    checkCopy(unfinished);
    flush(unfinished);
    publish(unfinished, file);
    flush(dirname(file));
  } catch (error) {
    if (!isNoSpace(error)) throw error;
    throw new StartError('disk-full', 'There is not enough space.');
  } finally {
    removeDatabase(unfinished);
  }
}

function fileExists(): StartError {
  return new StartError('file-exists', 'The backup file exists already.');
}

/** Gives the file its name, unless something has that name by now. */
function publish(from: string, to: string): void {
  try {
    Deno.linkSync(from, to);
    return;
  } catch (error) {
    if (error instanceof Deno.errors.AlreadyExists) throw fileExists();
  }
  // A memory stick may not know a second name for a file. A lock then keeps other backups from doing the same, so that
  // nothing unfinished ever has the final name.
  const marker = `${to}.unfinished`;
  using lock = Deno.openSync(marker, {
    write: true,
    create: true,
    mode: 0o600,
  });
  lock.lockSync(true);
  try {
    if (exists(to)) throw fileExists();
    Deno.renameSync(from, to);
  } finally {
    removeFile(marker);
  }
}

function isIn(folder: string, file: string): boolean {
  try {
    return Deno.realPathSync(folder) === Deno.realPathSync(dirname(file));
  } catch {
    return false; // The folder of the file is not there.
  }
}

/** SQLite gives its number, the system its code, and `backup` only the words of SQLite. */
function isNoSpace(error: unknown): boolean {
  if (error instanceof Error && error.message === 'database or disk is full') {
    return true;
  }
  return isFull(error) ||
    (error as { code?: unknown } | null)?.code === 'ENOSPC';
}

/** More pages than a database can have. */
const ALL = 2 ** 31 - 1;

/**
 * One consistent state, whatever is written meanwhile: all pages are read in one step. `VACUUM INTO` would do
 * the same, but Deno allows it only to programs with every permission.
 */
async function copy(database: string, file: string): Promise<void> {
  using source = closing(openReader(database));
  refuseNewer(source.db, 'home');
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
  makeOneFile(copied.db);
}

/**
 * Replaces the data of a Home that is not running. Returns where the data from before is now, or `null` when
 * there was none. If this stops half-way or fails, the old data is still in use, with everything in it.
 */
export function restore(
  data: string,
  file: string,
  now = Date.now(),
): string | null {
  using folder = DataFolder.open(data);
  const { database } = folder;
  const next = `${database}-restoring`;
  const source = explained(
    () => Deno.realPathSync(file),
    'The backup file cannot be read.',
  );
  if (isIn(data, source) && basename(source).startsWith(basename(next))) {
    throw new StartError(
      'own-name',
      'This is what an interrupted restore has left. Give it another name first.',
    );
  }
  removeDatabase(next);
  try {
    explained(
      () => copyFiles(source, next),
      'The backup file cannot be read, or there is not enough space.',
    );
    check(next);
    markNext(next, now);
    flush(next);
    const old = exists(database)
      ? keepOld(database, data, now)
      : keepLog(database, data, now);
    Deno.renameSync(next, database);
    flush(data);
    return old;
  } catch (error) {
    if (!isNoSpace(error)) throw error;
    throw new StartError('disk-full', 'There is not enough space.');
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
  makeOneFile(db);
}

/** As it is on the disk now, not as it was in memory. */
function checkCopy(file: string): void {
  using copied = closing(openReader(file));
  requireWhole(copied.db);
}

/** Refuses what is not a whole backup of a Home that this Altay understands. */
function check(file: string): void {
  try {
    using opened = closing(openWriter(file));
    requireWhole(opened.db);
    // First, because a newer one may say in another way whose it is.
    if (isNewer(opened.db, MIGRATIONS)) throw newerBackup();
    requireMigrations(opened.db);
    requireHome(opened.db);
  } catch (error) {
    if (error instanceof StartError || isNoSpace(error)) throw error;
    throw new StartError('no-backup', 'This file is not a backup of Altay.');
  }
}

function newerBackup(): StartError {
  return new StartError(
    'newer-backup',
    'This backup was made by a newer Altay, and this version cannot read it. Nothing was changed. Use the newer version, or a backup that was made with this version or an older one.',
  );
}

function requireWhole(db: Database): void {
  const found = row<{ integrity_check: string }>(db, 'PRAGMA integrity_check');
  if (found?.integrity_check !== 'ok') {
    throw new StartError('damaged', 'The data is damaged.');
  }
}

/** Every Altay has the first one. Without it, this one would make all tables again, over those that are there. */
function requireMigrations(db: Database): void {
  const first = 'SELECT 1 FROM migrations WHERE id = ?';
  if (row(db, first, MIGRATIONS[0].id) !== undefined) return;
  throw new Error('the list of migrations is lost');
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
function keepOld(database: string, data: string, now: number): string {
  const old = nameBeside(data, 'restore', now);
  try {
    copyFiles(database, old);
    flush(data);
    emptyLog(database);
  } catch (error) {
    removeDatabase(old);
    if (error instanceof StartError) throw error;
    throw new StartError('disk-full', 'There is not enough space.');
  }
  // Only a damaged database still has these. They must not meet the restored one.
  for (const end of ['-wal', '-shm']) removeFile(database + end);
  return old;
}

/** A log without its database, such as from an interrupted removal, would become a part of the restored one. */
function keepLog(database: string, data: string, now: number): string | null {
  removeFile(`${database}-shm`);
  if (!exists(`${database}-wal`)) return null;
  const old = `${nameBeside(data, 'restore', now)}-wal`;
  Deno.renameSync(`${database}-wal`, old);
  flush(data);
  return old;
}

/** With the write-ahead log, if there is one: it has the latest changes. */
function copyFiles(from: string, to: string): void {
  for (const end of ['', '-wal']) {
    if (end !== '' && !exists(from + end)) continue;
    if (!claim(to + end)) throw new Error('the name is taken');
    Deno.copyFileSync(from + end, to + end);
    Deno.chmodSync(to + end, 0o600);
    flush(to + end);
  }
}

/**
 * Puts the write-ahead log into the old database, which can then lose it. Fails when that is not possible, unless the
 * database is damaged: that may be the reason for the restore, and nothing more can be done with it.
 */
function emptyLog(database: string): void {
  let isBusy: boolean;
  try {
    using opened = closing(openWriter(database));
    const sql = 'PRAGMA wal_checkpoint(TRUNCATE)';
    isBusy = row<{ busy: number }>(opened.db, sql)?.busy !== 0;
  } catch (error) {
    if (isDamaged(error)) return;
    throw error;
  }
  if (!isBusy) return;
  throw new StartError(
    'data-in-use',
    'Another program is using the present data. Nothing was changed.',
  );
}

/** Without a write-ahead log, so that the one file has everything. Throws if something stays outside of it. */
function makeOneFile(db: Database): void {
  const mode = row<{ journal_mode: string }>(
    db,
    'PRAGMA journal_mode = DELETE',
  );
  if (mode?.journal_mode !== 'delete') throw new Error('not one file');
}

function explained<T>(work: () => T, help: string): T {
  try {
    return work();
  } catch {
    throw new StartError('file', help);
  }
}
