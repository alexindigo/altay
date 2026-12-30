// Positions, runs and the log of this node. See the Home-Facade API, sections 3 and 8.3.
import type { Cut, Id, Position } from '#altay/contract/ids.ts';
import type { Entry } from '#altay/contract/revision.ts';
import { type Bytes, randomBytes } from '#altay/crypto/bytes.ts';
import { formatPosition, parsePosition } from '#altay/crypto/ids.ts';
import { type Database, row, run as change } from './database.ts';

export type Role = 'home' | 'facade';

export type NodeRow = {
  node: Id;
  role: Role;
  seq: number;
  pos: number;
  paired: 0 | 1;
  filled: 0 | 1;
};

export function readNode(db: Database): NodeRow {
  return row<NodeRow>(
    db,
    'SELECT node, role, seq, pos, paired, filled FROM node',
  )!;
}

/** For a new database. A Facade shows nothing until its first full exchange ends. */
export function createNode(db: Database, node: Id, role: Role): void {
  change(
    db,
    `INSERT INTO node (id, node, role, seq, pos, paired, filled, pruned)
     VALUES (1, ?, ?, 0, 0, 0, ?, 0)`,
    node,
    role,
    role === 'home' ? 1 : 0,
  );
}

/** For device passwords. The same for a whole installation: Home makes it, and a Facade gets it with `filled`. */
export function saltOf(db: Database): Bytes | null {
  return row<{ salt: Bytes | null }>(db, 'SELECT salt FROM node')?.salt ?? null;
}

/** Part of a transaction. */
export function setSalt(db: Database, salt: Bytes): void {
  change(db, 'UPDATE node SET salt = ?', salt);
}

/** Every run begins with `started`, so `head` always belongs to the present run. */
export function startRun(db: Database, run: Id): void {
  const seq = readNode(db).seq + 1;
  change(db, 'INSERT INTO runs VALUES (?, ?, ?)', run, seq, seq);
  appendEntries(db, run, [{ at: formatPosition(run, seq), type: 'started' }]);
}

/** The run of the process that opened the database last. */
export function currentRun(db: Database): Id | null {
  const last = 'SELECT run FROM runs ORDER BY first DESC LIMIT 1';
  return row<{ run: Id }>(db, last)?.run ?? null;
}

/**
 * The first position after `last` that may be used, and without a hit simply the next one. After a hit it goes on by a
 * random distance, and the longest one doubles each time. So with a million positions in a row in its way it looks at
 * about twenty, and nobody can know which ones.
 */
export async function nextFree(
  last: number,
  isFree: (seq: number) => Promise<boolean>,
): Promise<number> {
  let seq = last + 1;
  for (let longest = 1; !await isFree(seq); longest *= 2) {
    seq += 1 + randomBelow(longest);
  }
  return seq;
}

function randomBelow(limit: number): number {
  const number = randomBytes(6).reduce((all, byte) => all * 256 + byte, 0);
  return number % limit;
}

/**
 * Moves `seq` on. There can be gaps, where positions were skipped. Without a peer the entries themselves are not kept.
 * The revisions must be stored in the same transaction.
 */
export function appendEntries(
  db: Database,
  run: Id,
  entries: readonly Entry[],
): void {
  const node = readNode(db);
  let { seq } = node;
  for (const entry of entries) {
    const at = parsePosition(entry.at);
    if (at === null || at.run !== run || at.seq <= seq) {
      throw new Error('a position that is not the next one');
    }
    seq = at.seq;
    if (isLogged(node, entry)) insertEntry(db, run, seq, entry);
  }
  change(db, 'UPDATE node SET seq = ?', seq);
  change(db, 'UPDATE runs SET last = ? WHERE run = ?', seq, run);
}

/** Without a peer nothing is logged. Home keeps its own refused edits: they only take up a position. */
function isLogged({ paired, role }: NodeRow, { type }: Entry): boolean {
  return paired === 1 && !(type === 'refused' && role === 'home');
}

function insertEntry(db: Database, run: Id, seq: number, entry: Entry): void {
  const { at: _, type, ...data } = entry;
  const rev = entry.type === 'revision' ? entry.revision.rev : null;
  // The content of a refused edit is in its own table.
  const text = entry.type === 'refused' ? '{}' : JSON.stringify(data);
  change(
    db,
    'INSERT INTO log (seq, run, type, rev, data) VALUES (?, ?, ?, ?, ?)',
    seq,
    run,
    type,
    rev,
    rev === null ? text : null,
  );
}

/** Is this position in the log of this node, as far as it knows? */
export function contains(db: Database, cut: Cut): boolean {
  if (cut === null) return true;
  const at = parsePosition(cut);
  return at !== null && row(
        db,
        'SELECT 1 FROM runs WHERE run = ? AND ? BETWEEN first AND last',
        at.run,
        at.seq,
      ) !== undefined;
}

/** Is this a position in any run of this node, also one that its log has not reached? */
export function isOwn(db: Database, cut: Cut): boolean {
  const at = cut === null ? null : parsePosition(cut);
  return at !== null &&
    row(db, 'SELECT 1 FROM runs WHERE run = ?', at.run) !== undefined;
}

/** A position that this process will use itself. Nobody can have it yet, except after `goesOnTwice`. */
export function isAhead(db: Database, run: Id, cut: Cut): boolean {
  const at = cut === null ? null : parsePosition(cut);
  return at !== null && at.run === run && at.seq > readNode(db).seq;
}

/** Is something stored at a position that this process will use itself? */
export function hasAhead(db: Database, run: Id): boolean {
  const { seq } = readNode(db);
  return ['revisions', 'refused'].some((table) =>
    row(
      db,
      `SELECT 1 FROM ${table} WHERE rev > ?1 || '.' AND rev < ?1 || '/'
         AND CAST(substr(rev, 28) AS INTEGER) > ?2 LIMIT 1`,
      run,
      seq,
    ) !== undefined
  );
}

/** Has this node processed the peer's log up to here? */
export function hasProcessed(db: Database, cut: Cut): boolean {
  if (cut === null) return true;
  const at = parsePosition(cut);
  return at !== null && row(
        db,
        'SELECT 1 FROM peer_runs WHERE run = ? AND processed >= ?',
        at.run,
        at.seq,
      ) !== undefined;
}

/** The latest position in each log that changed this collection (11.1). */
export function latestOf(
  db: Database,
  collection: Id,
): { home: Cut; facade: Cut } {
  return row<{ home: Cut; facade: Cut }>(
    db,
    'SELECT home, facade FROM collections WHERE id = ?',
    collection,
  ) ?? { home: null, facade: null };
}

export function setLatest(
  db: Database,
  collection: Id,
  log: Role,
  at: Position,
): void {
  const column = log === 'home' ? 'home' : 'facade';
  change(
    db,
    `UPDATE collections SET ${column} = ? WHERE id = ?`,
    at,
    collection,
  );
}

export function nextPos(db: Database): number {
  return row<{ pos: number }>(
    db,
    'UPDATE node SET pos = pos + 1 RETURNING pos',
  )!.pos;
}
