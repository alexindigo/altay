// A write that is being prepared: its positions, its log entries and its sealed revisions.
import type { Id, Position } from '#altay/contract/ids.ts';
import type {
  Entry,
  OtherEntry,
  Plain,
  Revision,
} from '#altay/contract/revision.ts';
import { formatPosition, markOf } from '#altay/crypto/ids.ts';
import type { CollectionKeys } from '#altay/crypto/keys.ts';
import { type Edit, sealRevision } from '#altay/crypto/revision.ts';
import { noteConflicts } from './conflicts.ts';
import type { Database } from './database.ts';
import { appendEntries, nextFree, readNode, setLatest } from './log.ts';
import type { Device } from './place.ts';
import { endedBy } from './refuse.ts';
import { deleteRefused, insertRefused } from './refused.ts';
import { holdRevisions, isNamed, type Marked, withMark } from './revisions.ts';
import type { Store } from './store.ts';

export class Draft {
  readonly entries: Entry[] = [];
  readonly revisions: Marked[] = [];
  readonly refused: { revision: Revision; device: Device }[] = [];
  /** Refused edits that a new version makes needless. */
  readonly ended: Position[] = [];
  readonly #store: Store;
  readonly #run: Id;
  readonly #db: Database;
  #seq: number;

  /** Only within a write, so that nobody else takes the same positions. */
  constructor(store: Store, db: Database) {
    this.#store = store;
    this.#run = store.run;
    this.#db = db;
    this.#seq = readNode(db).seq;
  }

  next(): Position {
    return formatPosition(this.#run, ++this.#seq);
  }

  add(entry: OtherEntry): void {
    this.entries.push({ at: this.next(), ...entry });
  }

  /**
   * For a revision: not one that something in this collection names already, or the revision would count as replaced from
   * the first moment. A forged version can do that (amendment 27). Nor one that something named which is cleaned up here:
   * the other node can still have it (amendment 36).
   */
  async #nextFree(collection: Id): Promise<Position> {
    this.#seq = await nextFree(this.#seq, async (seq) => {
      const mark = await markOf(formatPosition(this.#run, seq));
      return !this.#store.cleanedNames.has(mark) &&
        !isNamed(this.#db, collection, mark);
    });
    return formatPosition(this.#run, this.#seq);
  }

  /** Returns the ETag content of the new revision. */
  async seal(
    keys: CollectionKeys,
    edit: Omit<Edit, 'rev'>,
    plain: Plain,
  ): Promise<Marked> {
    const at = await this.#nextFree(edit.collection);
    const marked = await withMark(
      await sealRevision(keys, { ...edit, rev: at }, plain),
    );
    this.entries.push({ at, type: 'revision', revision: marked.revision });
    this.revisions.push(marked);
    this.ended.push(
      ...await endedBy(this.#db, keys, marked.revision, plain),
    );
    return marked;
  }

  /** An edit that an app lost with 412. It is no version of anything. */
  async refuse(
    keys: CollectionKeys,
    edit: Omit<Edit, 'rev' | 'replaces'>,
    plain: Plain,
    device: Device,
  ): Promise<void> {
    const at = this.next();
    const whole = { ...edit, rev: at, replaces: [] };
    const revision = await sealRevision(keys, whole, plain);
    this.entries.push({ at, type: 'refused', device: device.id, revision });
    this.refused.push({ revision, device });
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
  for (const rev of draft.ended) deleteRefused(db, rev);
  appendEntries(db, store.run, draft.entries);
  for (const { revision, device } of draft.refused) {
    const account = store.role === 'home' ? device.account : null;
    insertRefused(db, { revision, device: device.id, account, learned: now });
  }
}
