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
  /** `altay restore` or the admin says that Home was restored, and no full exchange has followed yet. */
  expected: boolean;
  /** The Facade says that Home was rolled back, and nobody else does: the admin is asked. */
  asked: boolean;
};

const NOTHING: Exchange = {
  waiting: null,
  noticed: null,
  decided: null,
  expected: false,
  asked: false,
};

/** Only the Facade says that Home was rolled back. Nothing was applied, and the admin is asked (amendment 25). */
export class UnexpectedRollback extends Error {
  override name = 'UnexpectedRollback';
  constructor() {
    super('nobody at Home knows of a restore');
  }
}

export function readExchange(db: Database): Exchange {
  type Row =
    & Record<'waiting' | 'noticed' | 'decided', string | null>
    & Record<'expected' | 'asked', number>;
  const sql = 'SELECT waiting, noticed, decided, expected, asked FROM exchange';
  const found = row<Row>(db, sql);
  if (found === undefined) return NOTHING;
  const { waiting, noticed, decided, expected, asked } = found;
  const parse = (text: unknown) =>
    typeof text === 'string' ? JSON.parse(text) : null;
  return {
    waiting: parse(waiting),
    noticed: parse(noticed),
    decided: parse(decided),
    expected: expected === 1,
    asked: asked === 1,
  };
}

/** Part of a transaction. */
export function writeExchange(db: Database, change: Partial<Exchange>): void {
  const { waiting, noticed, decided, expected, asked } = {
    ...readExchange(db),
    ...change,
  };
  const text = (value: unknown) => value && JSON.stringify(value);
  run(
    db,
    `INSERT OR REPLACE INTO exchange
       (id, waiting, noticed, decided, expected, asked)
     VALUES (1, ?, ?, ?, ?, ?)`,
    text(waiting) as string | null,
    text(noticed) as string | null,
    text(decided) as string | null,
    Number(expected),
    Number(asked),
  );
}

/**
 * Part of a transaction, also in a backup before anyone uses it. Home was restored: that is known here, and not from the
 * Facade. So a rollback of which the Facade tells is no surprise.
 */
export function expectRollback(db: Database): void {
  writeExchange(db, { expected: true, asked: false });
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
  /** Home was rolled back, and that is expected. Only then Home believes what the Facade says about removals. */
  restored: boolean;
  newView: boolean;
};

/**
 * Home, part of a transaction: the Facade answered `hello`. `null`: it says that Home was rolled back, and Home knows of
 * no restore. Then the question for the admin is all that is stored, as if there had been no answer.
 */
export function receiveHello(
  db: Database,
  theirs: State,
  filled: boolean,
  now: number,
): Greeting | null {
  const { processed } = theirs;
  const { waiting, noticed, decided, expected } = readExchange(db);
  const wasApplied = waiting !== null && theirs.processed !== null &&
    contains(db, theirs.processed) &&
    seqOf(theirs.processed) >= seqOf(waiting.merged);
  const own = stateOf(db, now);
  const back = rolledBack(
    wasApplied ? { ...own, processed: waiting.facade } : own,
    theirs,
  );
  // The exchange after a restore starts again. Home had everything of it when it logged `merged`.
  const isDecided = decided !== null && decided.processed === processed;
  if (back && !expected && !isDecided) {
    writeExchange(db, { asked: true });
    return null;
  }
  // In order: whatever was restored had everything that the Facade knows. Nobody may refer to that restore later.
  writeExchange(
    db,
    back ? { asked: false } : { asked: false, expected: false, noticed: null },
  );
  let newView = wasApplied && resumed(db, theirs.runs, now);
  const mine = stateOf(db, now);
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
    rollback: back && !isDecided ? { processed } : null,
    restored: back && expected,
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
