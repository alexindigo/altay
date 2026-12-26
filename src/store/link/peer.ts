// What a node knows about its own log and about its peer's. See the Home-Facade API, sections 3 and 8.4.
import type { Cut, Id, Run } from '#altay/contract/ids.ts';
import type { State } from '#altay/contract/revision.ts';
import { formatPosition, parsePosition } from '#altay/crypto/ids.ts';
import { type Database, row, rows, run } from '../database.ts';
import { currentRun, readNode, type Role } from '../log.ts';
import { processedUpTo, runsContain, seqOf } from './cuts.ts';

export type Cuts = { processed: Cut; confirmed: Cut; pruned: number };

export function readCuts(db: Database): Cuts {
  return row<Cuts>(db, 'SELECT processed, confirmed, pruned FROM node')!;
}

export function headOf(db: Database): Cut {
  const present = currentRun(db);
  return present === null ? null : formatPosition(present, readNode(db).seq);
}

export function runsOf(db: Database): Run[] {
  return rows<Run>(db, 'SELECT run, first, last FROM runs ORDER BY first')
    .map(({ run, first, last }) => ({ run, first, last }));
}

/** The peer's own table, as it was in its last `hello`. */
export function peerRunsOf(db: Database): Run[] {
  return rows<Run>(
    db,
    `SELECT run, first, last FROM peer_runs
     WHERE first IS NOT NULL ORDER BY first`,
  ).map(({ run, first, last }) => ({ run, first, last }));
}

export function stateOf(db: Database, time: number): State {
  const { processed, confirmed } = readCuts(db);
  return {
    time,
    head: headOf(db),
    processed,
    confirmed,
    runs: runsOf(db),
    peerRuns: peerRunsOf(db),
  };
}

export const peerOf = (role: Role): Role => role === 'home' ? 'facade' : 'home';

/** Part of a transaction. True when a run is new here: then a new `view` is needed (section 3). */
export function receiveTable(db: Database, table: readonly Run[]): boolean {
  let news = false;
  run(db, 'UPDATE peer_runs SET first = NULL, last = NULL');
  for (const { run: id, first, last } of table) {
    const known = 'SELECT 1 FROM peer_runs WHERE run = ?';
    if (row(db, known, id) === undefined) news = true;
    run(
      db,
      `INSERT INTO peer_runs (run, first, last) VALUES (?, ?, ?)
       ON CONFLICT DO UPDATE SET first = excluded.first, last = excluded.last`,
      id,
      first,
      last,
    );
  }
  return news;
}

/** Part of a transaction. Everything up to these positions, each in its run, has been processed. */
export function noteProcessed(db: Database, cuts: readonly Cut[]): void {
  const highest = new Map<Id, number>();
  for (const cut of cuts) {
    const at = cut === null ? null : parsePosition(cut);
    if (at === null) continue;
    highest.set(at.run, Math.max(at.seq, highest.get(at.run) ?? 0));
  }
  for (const [id, seq] of highest) {
    run(
      db,
      `INSERT INTO peer_runs (run, processed) VALUES (?, ?)
       ON CONFLICT DO UPDATE SET processed = max(processed, excluded.processed)`,
      id,
      seq,
    );
  }
}

export function setProcessed(db: Database, cut: Cut): void {
  run(db, 'UPDATE node SET processed = ?', cut);
}

/** The end of a full exchange, on both nodes: the peer's log counts as applied up to `cut`. */
export function resumeFrom(
  db: Database,
  role: Role,
  cut: Cut,
  table: readonly Run[],
): boolean {
  const news = receiveTable(db, table);
  setProcessed(db, cut);
  run(db, 'UPDATE node SET filled = 1');
  noteProcessed(db, processedUpTo(cut, table));
  if (cut !== null) latestFromHeld(db, peerOf(role), cut, table);
  return news;
}

/** The latest positions of 11.1 after a full exchange: only those that count as processed. */
function latestFromHeld(
  db: Database,
  peer: Role,
  cut: Cut,
  table: readonly Run[],
): void {
  const limit = seqOf(cut);
  const latest = new Map<Id, Cut>();
  const column = peer === 'home' ? 'home' : 'facade';
  type Known = { id: Id; at: Cut };
  const known = `SELECT id, ${column} AS at FROM collections`;
  for (const { id, at } of rows<Known>(db, known)) {
    latest.set(id, runsContain(table, at) ? at : null);
  }
  const held =
    "SELECT collection AS id, rev AS at FROM revisions WHERE place = 'held'";
  for (const { id, at } of rows<Known>(db, held)) {
    if (
      seqOf(at) <= limit && seqOf(at) > seqOf(latest.get(id) ?? null) &&
      runsContain(table, at)
    ) latest.set(id, at);
  }
  // A position of a peer that is gone means nothing to the present one.
  for (const [id, at] of latest) {
    run(db, `UPDATE collections SET ${column} = ? WHERE id = ?`, at, id);
  }
}

/** After `merged` its position counts as the latest one of Home for every collection (8.5). */
export function setLatestOfAll(db: Database, log: Role, at: Cut): void {
  const column = log === 'home' ? 'home' : 'facade';
  run(db, `UPDATE collections SET ${column} = ?`, at);
}
