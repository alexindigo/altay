// Edits that apps lost with 412. They wait for a person on the web pages of Home. See amendment 14 of the
// Home-Facade API. No version of an item depends on them, and apps never see them.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { RefusedEntry, Revision } from '#altay/contract/revision.ts';
import { fromBase64, toBase64 } from '#altay/crypto/bytes.ts';
import { parsePosition } from '#altay/crypto/ids.ts';
import { type Database, row, rows, run } from './database.ts';

/** Without its content. */
export type RefusedEdit = {
  rev: Position;
  collection: Id;
  /** The item it was for. That can have another name by now: then `uidTag` tells. */
  object: string;
  uidTag: string | null;
  /** Can be a removed one. */
  device: Id;
  /** Whose device it was. `null` when nobody knows any more, and on a Facade. */
  account: Id | null;
  /** When the edit was made, by the clock of the node that refused it. */
  time: number;
  /** When this node learned of it. */
  learned: number;
  /** Was it refused by this node itself? */
  here: boolean;
};

export type NewRefused = {
  revision: Revision;
  device: Id;
  account: Id | null;
  learned: number;
};

/** Part of a transaction. If the log has an entry at its position, both go together from now on. */
export function insertRefused(db: Database, edit: NewRefused): void {
  const { rev, collection, object, key, time, uidTag, sealed } = edit.revision;
  run(
    db,
    `INSERT INTO refused (rev, collection, object, key, time, uid_tag, device,
       account, learned, entry, sealed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
       (SELECT seq FROM log WHERE run = ? AND seq = ?), ?)`,
    rev,
    collection,
    object,
    key,
    time,
    uidTag,
    edit.device,
    edit.account,
    edit.learned,
    parsePosition(rev)!.run,
    parsePosition(rev)!.seq,
    fromBase64(sealed),
  );
}

type SealedRow = {
  rev: Position;
  collection: Id;
  object: string;
  key: Id;
  time: number;
  uid_tag: string | null;
  device: Id;
  sealed: Uint8Array<ArrayBuffer>;
};

const SEALED =
  `SELECT rev, collection, object, key, time, uid_tag, device, sealed
  FROM refused`;

function toEntry(found: SealedRow): RefusedEntry {
  const { device, uid_tag: uidTag, sealed, ...fields } = found;
  const revision: Revision = {
    ...fields,
    uidTag,
    kind: 'item',
    replaces: [],
    sealed: toBase64(sealed),
  };
  return { type: 'refused', device, revision };
}

/** With its content, sealed. For `openRevision`, and for the log entry at this position. */
export function loadRefused(db: Database, rev: Position): RefusedEntry | null {
  const found = row<SealedRow>(db, `${SEALED} WHERE rev = ?`, rev);
  return found === undefined ? null : toEntry(found);
}

/** Facade: those that Home has not confirmed, in the order of the log, for a full exchange. */
export function* unconfirmedRefused(
  db: Database,
  after = 0,
): Generator<{ seq: number; entry: RefusedEntry }> {
  let seq = after;
  while (true) {
    const found = row<SealedRow & { entry: number }>(
      db,
      `${SEALED.replace('rev,', 'rev, entry,')}
       WHERE entry > ? ORDER BY entry LIMIT 1`,
      seq,
    );
    if (found === undefined) return;
    const { entry, ...rest } = found;
    seq = entry;
    yield { seq, entry: toEntry(rest) };
  }
}

type ListRow = Omit<RefusedEdit, 'uidTag' | 'here'> & {
  uid_tag: string | null;
  here: 0 | 1;
};

/** The latest first. */
export function listRefused(db: Database, collection?: Id): RefusedEdit[] {
  return rows<ListRow>(
    db,
    `SELECT rev, collection, object, uid_tag, device, account, time, learned,
       EXISTS (SELECT 1 FROM runs WHERE run = substr(rev, 1, 26)) AS here
     FROM refused WHERE collection = coalesce(?, collection)
     ORDER BY learned DESC, time DESC, rev`,
    collection ?? null,
  ).map(({ uid_tag: uidTag, here, ...rest }) => ({
    ...rest,
    uidTag,
    here: here === 1,
  }));
}

/** Part of a transaction. For good, together with its log entry. False when it is not here. */
export function deleteRefused(db: Database, rev: Position): boolean {
  const found = row<{ entry: number | null }>(
    db,
    'SELECT entry FROM refused WHERE rev = ?',
    rev,
  );
  if (found === undefined) return false;
  run(db, 'DELETE FROM log WHERE seq = ?', found.entry);
  run(db, 'DELETE FROM refused WHERE rev = ?', rev);
  return true;
}

/** Part of a transaction. Home: all that it learned of before `time`. Returns how many. */
export function deleteRefusedBefore(db: Database, time: number): number {
  const old = 'SELECT rev FROM refused WHERE learned < ?';
  return deleteAll(db, rows(db, old, time));
}

/** Part of a transaction. The collection was removed (rule 8). */
export function forgetRefused(db: Database, collection: Id): void {
  const all = 'SELECT rev FROM refused WHERE collection = ?';
  deleteAll(db, rows(db, all, collection));
}

function deleteAll(db: Database, found: { rev: Position }[]): number {
  for (const { rev } of found) deleteRefused(db, rev);
  return found.length;
}
