// The own log on its way to the peer, and what the peer has confirmed. See the Home-Facade API, 8.3 and 8.4.
import type { Cut, Id, Position } from '#altay/contract/ids.ts';
import type { Entry, LogPage } from '#altay/contract/revision.ts';
import { formatPosition } from '#altay/crypto/ids.ts';
import { type Database, row, rows, run } from '../database.ts';
import { contains } from '../log.ts';
import { loadRefused } from '../refused.ts';
import { loadRevision } from '../revisions.ts';
import { seqOf } from './cuts.ts';
import { Budget, type PageLimits } from './limits.ts';
import { headOf, readCuts } from './peer.ts';

type LogRow = {
  seq: number;
  run: Id;
  type: string;
  rev: Position | null;
  data: string | null;
};

const CHUNK = 200;

function* logAfter(db: Database, seq: number): Generator<Entry> {
  let last = seq;
  while (true) {
    const found = rows<LogRow>(
      db,
      `SELECT seq, run, type, rev, data FROM log
       WHERE seq > ? ORDER BY seq LIMIT ${CHUNK}`,
      last,
    );
    for (const one of found) {
      last = one.seq;
      yield toEntry(db, one);
    }
    if (found.length < CHUNK) return;
  }
}

function toEntry(db: Database, { seq, run, type, rev, data }: LogRow): Entry {
  const at = formatPosition(run, seq);
  if (type === 'refused') return { at, ...loadRefused(db, at)! };
  if (rev === null) return { at, type, ...JSON.parse(data!) } as Entry;
  return { at, type: 'revision', revision: loadRevision(db, rev)! };
}

/** `full-needed` when entries after this position are gone, or it is not in this log. */
export function outgoing(
  db: Database,
  after: Cut,
  limits: PageLimits,
): LogPage | 'full-needed' {
  if (!contains(db, after) || seqOf(after) < readCuts(db).pruned) {
    return 'full-needed';
  }
  const head = headOf(db);
  const budget = new Budget(limits);
  const entries: Entry[] = [];
  for (const entry of logAfter(db, seqOf(after))) {
    if (!budget.take(entry)) {
      return { entries, through: entries.at(-1)!.at, head };
    }
    entries.push(entry);
  }
  return { entries, through: head, head };
}

/** Would `confirm` change anything? */
export function isConfirmed(db: Database, through: Cut): boolean {
  const { confirmed, pruned } = readCuts(db);
  return through === null || !contains(db, through) ||
    seqOf(through) <= Math.min(seqOf(confirmed), pruned);
}

/** Part of a transaction. The peer has processed this log up to here: older entries may go. */
export function confirm(db: Database, through: Cut, now: number): void {
  if (through === null || !contains(db, through)) return;
  const { confirmed, pruned } = readCuts(db);
  const seq = seqOf(through);
  if (seq > seqOf(confirmed)) run(db, 'UPDATE node SET confirmed = ?', through);
  if (seq <= pruned) return;
  run(
    db,
    `UPDATE revisions SET shared = ? WHERE shared IS NULL AND rev IN
       (SELECT rev FROM log WHERE seq <= ? AND rev IS NOT NULL)`,
    now,
    seq,
  );
  // On a Facade: rejected, or of a removed collection. Only the log still needed them.
  const over = row(db, "SELECT 1 FROM node WHERE role = 'facade'") === undefined
    ? []
    : rows<{ rev: Position }>(
      db,
      `SELECT l.rev FROM log l JOIN revisions r ON r.rev = l.rev
       WHERE l.seq <= ? AND r.place <> 'held'`,
      seq,
    );
  run(db, 'DELETE FROM log WHERE seq <= ?', seq);
  for (const { rev } of over) {
    run(db, 'DELETE FROM revisions WHERE rev = ?', rev);
  }
  run(db, 'UPDATE node SET pruned = ?', seq);
}
