// What Home sends in a full exchange, and how a Facade takes it. See the Home-Facade API, 8.5 steps 4 and 5.
import type { Id, Mark, Position, Run } from '#altay/contract/ids.ts';
import type { OtherEntry } from '#altay/contract/revision.ts';
import type { MergePage } from '#altay/net/link-calls.ts';
import {
  allCleared,
  applyCleared,
  prepareCleared,
  type PreparedCleared,
} from '../cleared.ts';
import { type Database, rows } from '../database.ts';
import { applyImport, prepareImport } from '../import.ts';
import type { Store } from '../store.ts';
import { applyOther, reject } from './apply.ts';
import {
  asidePages,
  dropAside,
  removedIds,
  storedDevices,
  storedRevisions,
} from './aside.ts';
import { Budget, type PageLimits } from './limits.ts';
import { resumeFrom, setLatestOfAll } from './peer.ts';

function* entriesOf(db: Database): Generator<OtherEntry> {
  for (const device of removedIds(db, 'device')) {
    yield { type: 'device-removed', device };
  }
  for (const id of removedIds(db, 'collection')) {
    yield { type: 'collection-removed', id };
  }
  for (const record of storedDevices(db)) yield { type: 'device', record };
  // The newest key of each collection.
  const newest = rows<{ collection: Id; key: Id }>(
    db,
    `SELECT collection, key FROM seal_roots s WHERE ord =
       (SELECT max(ord) FROM seal_roots WHERE collection = s.collection)
     ORDER BY collection`,
  );
  for (const { collection, key } of newest) {
    yield { type: 'key-ready', collection, key };
  }
  // Before the revisions, so that nothing that they name is stored first.
  for (const mark of allCleared(db)) yield { type: 'cleared', ...mark };
}

type Part =
  | { list: 'entries'; value: OtherEntry }
  | { list: 'rejected'; value: Position }
  | { list: 'revisions'; value: MergePage['revisions'][number] };

function* partsOf(db: Database): Generator<Part> {
  for (const value of entriesOf(db)) yield { list: 'entries', value };
  for (
    const { rev } of rows<{ rev: Position }>(
      db,
      'SELECT rev FROM rejected ORDER BY rev',
    )
  ) yield { list: 'rejected', value: rev };
  for (const { revision } of storedRevisions(db, ['held'])) {
    yield { list: 'revisions', value: revision };
  }
}

/** There is no limit to how many there are of these. */
const isCounted = (part: Part): boolean =>
  part.list === 'revisions' ||
  part.list === 'entries' && part.value.type === 'cleared';

/** `db` must be the view of the moment when `merged` was logged. Later edits come by `push`. */
export function* mergePages(
  db: Database,
  home: Position,
  limits: PageLimits,
): Generator<MergePage> {
  const empty = (): MergePage => ({
    home,
    entries: [],
    rejected: [],
    revisions: [],
  });
  let page = empty();
  let budget = new Budget(limits);
  for (const part of partsOf(db)) {
    const { list, value } = part;
    const items = isCounted(part) ? 1 : 0;
    if (!budget.take(value, items)) {
      yield page;
      page = empty();
      budget = new Budget(limits);
      budget.take(value, items);
    }
    (page[list] as unknown[]).push(value);
  }
  yield page;
}

/** Facade, within a write. The result belongs into its `commit`, and returns whether a new `view` is needed. */
export async function prepareResume(
  store: Store,
  db: Database,
  home: Position,
  table: readonly Run[],
): Promise<() => boolean> {
  const marks = new Map<Position, Mark>();
  /** One list for each page. */
  const cleared: PreparedCleared[][] = [];
  for (const { entries, revisions } of asidePages<MergePage>(db)) {
    cleared.push(
      await prepareCleared(
        entries.flatMap((one) => one.type === 'cleared' ? [one] : []),
      ),
    );
    for (const one of await prepareImport(store, db, revisions)) {
      marks.set(one.revision.rev, one.mark);
    }
  }
  return () => {
    const now = store.clock();
    let index = 0;
    for (const page of asidePages<MergePage>(db)) {
      for (const entry of page.entries) {
        if (entry.type !== 'cleared') applyOther(db, entry, null);
      }
      applyCleared(store, db, cleared[index++], now);
      for (const rev of page.rejected) reject(db, rev);
      const arrivals = page.revisions.map((revision) => ({
        revision,
        mark: marks.get(revision.rev)!,
        genuine: true,
        ends: [],
      }));
      applyImport(store, db, arrivals, now);
    }
    dropAside(db);
    const newView = resumeFrom(db, 'facade', home, table);
    setLatestOfAll(db, 'home', home);
    return newView;
  };
}
