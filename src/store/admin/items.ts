// Conflicts and history with readable content, and restoring. See the Home-Facade API, section 7.4.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Plain } from '#altay/contract/revision.ts';
import {
  contentOf,
  dateOf,
  hasOtherDifferences,
} from '#altay/admin/item-content.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import type {
  ConflictItem,
  Conflicts,
  HistoryPage,
  ItemCollection,
  ItemRef,
  ItemView,
  RestoreVersion,
  UnreadableEdit,
  Version,
} from '#altay/admin/types.ts';
import { newId } from '#altay/crypto/ids.ts';
import { type CollectionKeys, collectionKeys } from '#altay/crypto/keys.ts';
import { nameObject } from '#altay/crypto/tags.ts';
import { rootsOf } from '../access.ts';
import { type Database, row, rows, run } from '../database.ts';
import { applyDraft, Draft } from '../draft.ts';
import { openContent, sealingKey } from '../place.ts';
import {
  type Basis,
  basisOfShown,
  joinBases,
  objectRow,
  splitMarks,
  visibleRev,
} from '../revisions.ts';
import type { Store } from '../store.ts';
import { storedCollection } from './change.ts';
import { describeCollection } from './collections.ts';
import { deletedAt, readSettings } from './settings.ts';
import {
  conflictGroups,
  formatCursor,
  formatItem,
  type Group,
  groupOf,
  historyGroups,
  parseCursor,
  parseItem,
  type Stated,
} from './item-group.ts';

const PAGE = 25;

type ItemPlain = Extract<Plain, { kind: 'item' }>;

/** Opens items for one answer, and derives the keys of each collection once. */
export class ItemReader {
  readonly #db: Database;
  readonly #keys = new Map<Id, Promise<CollectionKeys>>();
  readonly #collections = new Map<Id, Promise<ItemCollection>>();

  constructor(db: Database) {
    this.#db = db;
  }

  async open(collection: Id, rev: Position): Promise<ItemPlain> {
    let keys = this.#keys.get(collection);
    if (keys === undefined) {
      const roots = rootsOf(this.#db, collection);
      if (roots === null) throw new Error('a collection without roots');
      this.#keys.set(collection, keys = collectionKeys(roots));
    }
    return await openContent(this.#db, { keys: await keys }, rev, 'item');
  }

  #collection(id: Id, removed: boolean): Promise<ItemCollection> {
    let found = this.#collections.get(id);
    if (found === undefined) {
      found = describeCollection(this.#db, id)
        .then((ref) => ({ ...ref!, removed }));
      this.#collections.set(id, found);
    }
    return found;
  }

  async ref(group: Group): Promise<ItemRef> {
    const { collection, versions, removed, changedAt } = group;
    const last = versions.find(({ kind }) => kind === 'item');
    const body = last && (await this.open(collection, last.rev)).body;
    return {
      id: formatItem(group),
      title: body === undefined ? null : contentOf(body).title,
      date: body === undefined ? null : dateOf(body),
      collection: await this.#collection(collection, removed),
      changedAt,
    };
  }

  async conflict(group: Group): Promise<ConflictItem> {
    const since = group.versions.flatMap(({ since }) => since ?? []);
    return {
      ...await this.ref(group),
      competing: since.length,
      refused: 0,
      deletedAt: deletedAt(Math.min(...since), readSettings(this.#db)),
    };
  }

  async view(
    group: Group,
    clockDifference: number | null,
  ): Promise<ItemView> {
    const bodies = new Map<Position, string>();
    for (const { rev, kind } of group.versions) {
      if (kind !== 'item') continue;
      bodies.set(rev, (await this.open(group.collection, rev)).body);
    }
    const settings = readSettings(this.#db);
    const versions = group.versions.map((one): Version => {
      const { rev, state, home, time, since } = one;
      const body = bodies.get(rev);
      const recorded = {
        id: rev,
        recordedBy: home === 1 ? 'home' as const : 'away' as const,
        recordedAt: time,
      };
      const content = body === undefined ? null : contentOf(body);
      return state === 'competing'
        ? {
          ...recorded,
          state,
          content: content!,
          deletedAt: deletedAt(since!, settings),
        }
        : { ...recorded, state, content };
    });
    const undecided = openVersions(group).flatMap(({ rev }) =>
      bodies.get(rev) ?? []
    );
    return {
      ...await this.ref(group),
      versions,
      otherDifferences: hasOtherDifferences(undecided),
      clockDifference,
    };
  }
}

/** What is shown, and what competes with it. */
function openVersions({ versions }: Group): Stated[] {
  return versions.filter(({ state }) => state !== 'replaced');
}

/** Did both nodes record versions that compete now? Only then do their clocks matter. */
export function isBetweenServers(group: Group): boolean {
  return new Set(openVersions(group).map(({ home }) => home)).size > 1;
}

export async function historyPage(
  db: Database,
  cursor: string | null,
): Promise<HistoryPage> {
  const after = cursor === null ? null : parseCursor(cursor);
  if (cursor !== null && after === null) throw new Refusal('bad_request');
  const reader = new ItemReader(db);
  const { groups, next } = historyGroups(db, after, PAGE);
  const items: ItemRef[] = [];
  for (const group of groups) items.push(await reader.ref(group));
  return { items, next: next && formatCursor(next) };
}

export async function listConflicts(db: Database): Promise<Conflicts> {
  const reader = new ItemReader(db);
  const conflicts: Conflicts['conflicts'] = [];
  for (const group of conflictGroups(db)) {
    conflicts.push(await reader.conflict(group));
  }
  const unreadable = await listUnreadable(db);
  return { conflicts, unreadable, recent: await historyPage(db, null) };
}

function groupIn(db: Database, item: string): Group {
  const key = parseItem(item);
  const group = key && groupOf(db, key);
  if (group === null) throw new Refusal('not_found');
  return group;
}

export async function viewItem(
  db: Database,
  item: string,
  clockDifference: number | null,
): Promise<ItemView> {
  return await new ItemReader(db).view(groupIn(db, item), clockDifference);
}

// Restoring

type Goal = { name: string; basis: Basis };

/** Saves a version once more, as an edit that knew all competing ones. Returns the item that is shown then. */
export async function restoreVersion(
  store: Store,
  item: string,
  { version, seen }: RestoreVersion,
): Promise<string> {
  return await store.write(async (db) => {
    const group = groupIn(db, item);
    if (group.removed) throw new Refusal('collection_removed');
    const { collection } = group;
    const undecided = openVersions(group);
    const isSeen = seen.length === undecided.length &&
      undecided.every(({ rev }) => seen.includes(rev));
    const chosen = group.versions.find(({ rev }) => rev === version);
    if (!isSeen || chosen === undefined) throw new Refusal('changed');
    if (chosen.kind !== 'item') throw new Refusal('bad_request');
    const reader = new ItemReader(db);
    const content = await reader.open(collection, version);
    const goal = await goalOf(db, reader, collection, chosen, content);
    const entry = storedCollection(db, collection);
    const keys = await collectionKeys(entry);
    const time = store.clock();
    const draft = new Draft(store.run, db);
    await draft.seal(keys, {
      collection,
      key: sealingKey(db, { ...entry, id: collection, access: 'write' }),
      replaces: joinBases(goal.basis, basisOf(undecided, 'competing')),
      time,
    }, { ...content, name: goal.name });
    store.commit(() => applyDraft(store, db, draft, time));
    const object = await nameObject(keys.index, goal.name);
    return formatItem({ collection, object });
  });
}

/**
 * Where a restored item goes: to the item that has its UID now, else to its old name, else to a new one, because
 * another item has that name (7.4).
 */
async function goalOf(
  db: Database,
  reader: ItemReader,
  collection: Id,
  { object, uid_tag: tag, mark, replaces }: Stated,
  { name, contentType }: ItemPlain,
): Promise<Goal> {
  const live = row<{ object: string; shown: Position }>(
    db,
    `SELECT object, shown FROM objects
     WHERE collection = ? AND uid_tag = ? AND visible = 1`,
    collection,
    tag,
  );
  if (live !== undefined) {
    return {
      name: (await reader.open(collection, live.shown)).name,
      basis: basisOfShown(db, collection, live.object),
    };
  }
  const there = objectRow(db, collection, object);
  if (visibleRev(there) === null || there!.uid_tag === tag) {
    return { name, basis: basisOfShown(db, collection, object) };
  }
  const ending = /^text\/calendar/i.test(contentType) ? 'ics' : 'vcf';
  return {
    name: `${newId()}.${ending}`,
    basis: { direct: [mark], older: splitMarks(replaces) },
  };
}

function basisOf(versions: readonly Stated[], state: Stated['state']): Basis {
  const found = versions.filter((one) => one.state === state);
  return {
    direct: found.map(({ mark }) => mark),
    older: found.flatMap(({ replaces }) => splitMarks(replaces)),
  };
}

// Edits that Home could not open or check (section 9)

type UnreadableRow = { rev: Position; collection: Id; receivedAt: number };

const UNREADABLE = `SELECT r.rev, r.collection, r.shared AS receivedAt
  FROM revisions r JOIN rejected x ON x.rev = r.rev
  WHERE r.place = 'quarantined' AND x.checked = 0`;

async function toUnreadable(
  db: Database,
  { rev, collection, receivedAt }: UnreadableRow,
): Promise<UnreadableEdit> {
  const known = await describeCollection(db, collection);
  return { id: rev, collection: known, receivedAt };
}

/** The latest first. */
export async function listUnreadable(db: Database): Promise<UnreadableEdit[]> {
  const found: UnreadableEdit[] = [];
  const all = `${UNREADABLE} ORDER BY r.shared DESC, r.id DESC`;
  for (const one of rows<UnreadableRow>(db, all)) {
    found.push(await toUnreadable(db, one));
  }
  return found;
}

export async function viewUnreadable(
  db: Database,
  edit: string,
): Promise<UnreadableEdit> {
  const found = row<UnreadableRow>(db, `${UNREADABLE} AND r.rev = ?`, edit);
  if (found === undefined) throw new Refusal('not_found');
  return await toUnreadable(db, found);
}

/** Only ends the notice. The edit stays in quarantine. */
export async function checkUnreadable(
  store: Store,
  edit: string,
): Promise<void> {
  await store.write(async (db) => {
    await viewUnreadable(db, edit);
    const check = 'UPDATE rejected SET checked = 1 WHERE rev = ?';
    store.commit(() => run(db, check, edit));
  });
}
