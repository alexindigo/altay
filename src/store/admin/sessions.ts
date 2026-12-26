// Signed-in browsers. The text in the cookie is not stored, only its hash.
import type { Id } from '#altay/contract/ids.ts';
import type { Browser } from '#altay/admin/types.ts';
import { type Database, row, rows, run } from '../database.ts';
import type { Store } from '../store.ts';

export type SessionRow = { id: Id; person: Id; used: number };

export type NewSession = {
  id: Id;
  hash: string;
  person: Id;
  browser: string;
};

export function sessionByHash(
  db: Database,
  hash: string,
): SessionRow | undefined {
  return row(db, 'SELECT id, person, used FROM sessions WHERE hash = ?', hash);
}

/**
 * Ends `old`, the session that this browser had before. False when the password is no longer `password`: it was
 * changed while it was being checked, and that ends every sign-in with the old one.
 */
export async function beginSession(
  store: Store,
  { id, hash, person, browser }: NewSession,
  password: string,
  old: string | null,
): Promise<boolean> {
  return await store.write((db) => {
    const current = 'SELECT 1 FROM people WHERE id = ? AND password = ?';
    // Within the transaction, because `altay password` is another process.
    const isCurrent = store.commit(() => {
      if (row(db, current, person, password) === undefined) return false;
      run(db, 'DELETE FROM sessions WHERE hash = ?', old);
      run(
        db,
        `INSERT INTO sessions (id, hash, person, browser, used)
         VALUES (?, ?, ?, ?, ?)`,
        id,
        hash,
        person,
        browser,
        store.clock(),
      );
      return true;
    });
    return Promise.resolve(isCurrent);
  });
}

export async function useSession(store: Store, id: Id): Promise<void> {
  await store.write((db) => {
    const update = 'UPDATE sessions SET used = ? WHERE id = ?';
    store.commit(() => run(db, update, store.clock(), id));
    return Promise.resolve();
  });
}

/** False when this person has no such session. */
export async function endSession(
  store: Store,
  person: Id,
  id: Id,
): Promise<boolean> {
  return await store.write((db) => {
    const end = 'DELETE FROM sessions WHERE id = ? AND person = ?';
    const change = () => run(db, end, id, person) > 0;
    return Promise.resolve(store.commit(change, { urgent: true }));
  });
}

/** Part of a transaction. All of this person, except `keep`. */
export function endSessions(db: Database, person: Id, keep: Id | null): void {
  run(
    db,
    'DELETE FROM sessions WHERE person = ? AND id IS NOT ?',
    person,
    keep,
  );
}

/** The one that asks first, then the ones used last. */
export function browsersOf(
  db: Database,
  person: Id,
  current: Id,
): Browser[] {
  type BrowserRow = Omit<Browser, 'current'>;
  return rows<BrowserRow>(
    db,
    `SELECT id, browser AS name, used AS lastUsed FROM sessions
     WHERE person = ? ORDER BY id <> ?, used DESC, id`,
    person,
    current,
  ).map((one) => ({ ...one, current: one.id === current }));
}
