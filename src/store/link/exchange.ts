// What Home remembers of a full exchange across restarts and restores. See the Home-Facade API, 8.5 and 10.1.
import type { Cut, Id, Position, Run } from '#altay/contract/ids.ts';
import type { State } from '#altay/contract/revision.ts';
import { type Database, row, rows, run } from '../database.ts';
import { contains } from '../log.ts';
import { rolledBack, seqOf } from './cuts.ts';
import { confirm } from './outgoing.ts';
import { receiveTable, resumeFrom, stateOf } from './peer.ts';

export type Exchange = {
  /** `merged` is logged, and Home does not know yet whether `resume` was applied. */
  waiting: { merged: Position; facade: Cut } | null;
  /** The present rollback, and the collections Home knew when it noticed it. */
  noticed: { processed: Cut; collections: Id[] } | null;
  /** The rollback for which access was decided. */
  decided: { processed: Cut } | null;
};

const NOTHING: Exchange = { waiting: null, noticed: null, decided: null };

export function readExchange(db: Database): Exchange {
  type Row = Record<keyof Exchange, string | null>;
  const sql = 'SELECT waiting, noticed, decided FROM exchange';
  const { waiting, noticed, decided } = row<Row>(db, sql) ?? NOTHING;
  const parse = (text: unknown) =>
    typeof text === 'string' ? JSON.parse(text) : null;
  return {
    waiting: parse(waiting),
    noticed: parse(noticed),
    decided: parse(decided),
  };
}

/** Part of a transaction. */
export function writeExchange(db: Database, change: Partial<Exchange>): void {
  const { waiting, noticed, decided } = { ...readExchange(db), ...change };
  const text = (value: unknown) => value && JSON.stringify(value);
  run(
    db,
    'INSERT OR REPLACE INTO exchange VALUES (1, ?, ?, ?)',
    text(waiting) as string | null,
    text(noticed) as string | null,
    text(decided) as string | null,
  );
}

export function forgetExchange(db: Database): void {
  writeExchange(db, NOTHING);
  run(db, 'DELETE FROM merge_sent');
}

export type Greeting = {
  /** A full exchange is needed. */
  full: boolean;
  /** Section 10.1 has to be applied. */
  rollback: { processed: Cut } | null;
  /** Home was rolled back, also when 10.1 was applied already and the exchange only starts again. */
  rolledBack: boolean;
  newView: boolean;
};

/** Home, part of a transaction: the Facade answered `hello`. */
export function receiveHello(
  db: Database,
  theirs: State,
  filled: boolean,
  now: number,
): Greeting {
  const { waiting } = readExchange(db);
  const wasApplied = waiting !== null && theirs.processed !== null &&
    contains(db, theirs.processed) &&
    seqOf(theirs.processed) >= seqOf(waiting.merged);
  let newView = wasApplied && resumed(db, theirs.runs, now);
  const mine = stateOf(db, now);
  const back = rolledBack(mine, theirs);
  const { processed } = theirs;
  const { noticed, decided } = readExchange(db);
  if (back && noticed?.processed !== processed) {
    const collections = rows<{ collection: Id }>(
      db,
      'SELECT collection FROM paths',
    ).map(({ collection }) => collection);
    writeExchange(db, { noticed: { processed, collections } });
  }
  newView = receiveTable(db, theirs.runs) || newView || back;
  return {
    full: !filled || back || rolledBack(theirs, mine),
    rollback: back && decided?.processed !== processed ? { processed } : null,
    rolledBack: back,
    newView,
  };
}

/** Home, part of a transaction: `resume` was applied. Returns whether a new `view` is needed. */
export function resumed(
  db: Database,
  table: readonly Run[],
  now: number,
): boolean {
  const { waiting } = readExchange(db);
  if (waiting === null) return false;
  const newView = resumeFrom(db, 'home', waiting.facade, table);
  confirm(db, waiting.merged, now);
  run(
    db,
    `UPDATE revisions SET shared = ? WHERE shared IS NULL
       AND rev IN (SELECT rev FROM merge_sent)`,
    now,
  );
  run(db, 'DELETE FROM merge_sent');
  writeExchange(db, { waiting: null });
  return newView;
}
