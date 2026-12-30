// One SQLite file: opening it, statements, and all-or-nothing changes. No rule of the design is in here.
// Statements never go through `exec`: its errors have no code, so a full disk would look like a defect.
import {
  DatabaseSync,
  type SQLInputValue,
  type StatementSync,
} from 'node:sqlite';
import type { Migration } from './schema.ts';

export type Database = DatabaseSync;
type Param = SQLInputValue;

const SQLITE_CORRUPT = 11;
const SQLITE_CONSTRAINT = 19;
const SQLITE_FULL = 13;
const SQLITE_NOTADB = 26;
const SQLITE_IOERR_SHMSIZE = 4874;

const statements = new WeakMap<Database, Map<string, StatementSync>>();

function statement(db: Database, sql: string): StatementSync {
  let known = statements.get(db);
  if (known === undefined) statements.set(db, known = new Map());
  let found = known.get(sql);
  if (found === undefined) known.set(sql, found = db.prepare(sql));
  return found;
}

export function rows<T>(db: Database, sql: string, ...params: Param[]): T[] {
  return statement(db, sql).all(...params) as T[];
}

export function row<T>(
  db: Database,
  sql: string,
  ...params: Param[]
): T | undefined {
  return statement(db, sql).get(...params) as T | undefined;
}

/** The number of changed rows. */
export function run(db: Database, sql: string, ...params: Param[]): number {
  return Number(statement(db, sql).run(...params).changes);
}

/** Everything that `work` changes is on disk when this returns. After an error nothing is changed. */
export function transaction<T>(db: Database, work: () => T): T {
  run(db, 'BEGIN IMMEDIATE');
  try {
    const result = work();
    run(db, 'COMMIT');
    return result;
  } catch (error) {
    // SQLite has already rolled back after some errors, such as a full disk.
    if (db.isTransaction) run(db, 'ROLLBACK');
    throw error;
  }
}

/** The disk has no room for a change. */
export function isFull(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return code === SQLITE_FULL || code === SQLITE_IOERR_SHMSIZE;
}

/** For example, a key that is taken already. */
export function isConstraint(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === 'number' && (code & 0xff) === SQLITE_CONSTRAINT;
}

/** The file is not a database, or not a whole one. */
export function isDamaged(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  // The kind of an error is in its lowest byte.
  return typeof code === 'number' &&
    [SQLITE_CORRUPT, SQLITE_NOTADB].includes(code & 0xff);
}

/**
 * Creates the file for its owner only. SQLite gives its other files the same mode. An existing file
 * is not opened here, because closing it again would drop the locks of this process.
 */
export function createFile(path: string): void {
  try {
    Deno.openSync(path, { write: true, createNew: true, mode: 0o600 }).close();
  } catch (error) {
    if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
  }
}

export function openWriter(path: string): Database {
  const db = new DatabaseSync(path);
  try {
    row(db, 'PRAGMA busy_timeout = 5000');
    const mode = row<{ journal_mode: string }>(
      db,
      'PRAGMA journal_mode = WAL',
    );
    if (mode?.journal_mode !== 'wal') throw new Error('no write-ahead log');
    run(db, 'PRAGMA synchronous = FULL');
    run(db, 'PRAGMA foreign_keys = ON');
    row(db, 'PRAGMA secure_delete = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openReader(path: string): Database {
  const db = new DatabaseSync(path, { readOnly: true });
  row(db, 'PRAGMA busy_timeout = 5000');
  return db;
}

/** It has a migration that is not known here, so a newer Altay has used it. */
export function isNewer(
  db: Database,
  migrations: readonly Migration[],
): boolean {
  const table = "SELECT 1 FROM sqlite_schema WHERE name = 'migrations'";
  if (row(db, table) === undefined) return false; // It is new.
  return rows<{ id: number }>(db, 'SELECT id FROM migrations')
    .some(({ id }) => !migrations.some((known) => known.id === id));
}

/** Each migration commits together with its receipt. Refuses a database made by a newer Altay. */
export function migrate(
  db: Database,
  migrations: readonly Migration[],
  now: number,
): void {
  if (isNewer(db, migrations)) {
    throw new Error('the database belongs to a newer version');
  }
  run(
    db,
    `CREATE TABLE IF NOT EXISTS migrations (
       id INTEGER PRIMARY KEY, name TEXT NOT NULL, time INTEGER NOT NULL
     ) STRICT`,
  );
  const done = rows<{ id: number }>(db, 'SELECT id FROM migrations')
    .map(({ id }) => id);
  for (const { id, name, sql } of migrations) {
    if (done.includes(id)) continue;
    transaction(db, () => {
      db.exec(sql); // many statements at once
      run(db, 'INSERT INTO migrations VALUES (?, ?, ?)', id, name, now);
    });
  }
}
