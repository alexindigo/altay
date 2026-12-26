// A write that is being prepared: its positions, its log entries and its sealed revisions.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Entry, OtherEntry, Plain } from '#altay/contract/revision.ts';
import { formatPosition } from '#altay/crypto/ids.ts';
import type { CollectionKeys } from '#altay/crypto/keys.ts';
import { type Edit, sealRevision } from '#altay/crypto/revision.ts';
import { noteConflicts } from './conflicts.ts';
import type { Database } from './database.ts';
import { appendEntries, readNode, setLatest } from './log.ts';
import { holdRevisions, type Marked, withMark } from './revisions.ts';
import type { Store } from './store.ts';

export class Draft {
  readonly entries: Entry[] = [];
  readonly revisions: Marked[] = [];
  readonly #run: Id;
  #seq: number;

  /** Only within a write, so that nobody else takes the same positions. */
  constructor(run: Id, db: Database) {
    this.#run = run;
    this.#seq = readNode(db).seq;
  }

  next(): Position {
    return formatPosition(this.#run, ++this.#seq);
  }

  add(entry: OtherEntry): void {
    this.entries.push({ at: this.next(), ...entry });
  }

  /** Returns the ETag content of the new revision. */
  async seal(
    keys: CollectionKeys,
    edit: Omit<Edit, 'rev'>,
    plain: Plain,
  ): Promise<Marked> {
    const at = this.next();
    const marked = await withMark(
      await sealRevision(keys, { ...edit, rev: at }, plain),
    );
    this.entries.push({ at, type: 'revision', revision: marked.revision });
    this.revisions.push(marked);
    return marked;
  }
}

/** Part of a transaction. */
export function applyDraft(
  store: Store,
  db: Database,
  draft: Draft,
  now: number,
): void {
  // Without a peer every revision counts as shared (7.4).
  const shared = readNode(db).paired ? null : now;
  const byCollection = Map.groupBy(
    draft.revisions,
    ({ revision }) => revision.collection,
  );
  for (const [collection, added] of byCollection) {
    const touched = holdRevisions(db, collection, added, shared);
    noteConflicts(store, db, collection, touched, now);
    setLatest(db, collection, store.role, added.at(-1)!.revision.rev);
  }
  appendEntries(db, store.run, draft.entries);
}
