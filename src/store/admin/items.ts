// Conflicts and history with readable content, and restoring. See the Home-Facade API, section 7.4.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Plain } from '#altay/contract/revision.ts';
import { firstDeletion } from '#altay/admin/deletion.ts';
import {
  contentOf,
  hasOtherDifferences,
  kindOf,
  timeOf,
} from '#altay/admin/item-content.ts';
import { Refusal } from '#altay/admin/refusal.ts';
import type {
  ConflictItem,
  Conflicts,
  Contents,
  Deletion,
  HistoryPage,
  ItemCollection,
  ItemKind,
  ItemRef,
  ItemView,
  RefusedEdit as RefusedView,
  RestoreVersion,
  Settings,
  UnreadableEdit,
  Version,
} from '#altay/admin/types.ts';
import { newId } from '#altay/crypto/ids.ts';
import { type CollectionKeys, collectionKeys } from '#altay/crypto/keys.ts';
import { openRevision } from '#altay/crypto/revision.ts';
import { nameObject } from '#altay/crypto/tags.ts';
import { rootsOf } from '../access.ts';
import { clearState } from '../cleared.ts';
import { type Database, row, rows, run } from '../database.ts';
import { applyDraft, Draft } from '../draft.ts';
import { openContent, sealingKey } from '../place.ts';
import { deleteRefused, loadRefused, type RefusedEdit } from '../refused.ts';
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
import { deviceNamed } from './devices.ts';
import { personById, refOf } from './household.ts';
import { deletedAt, readSettings } from './settings.ts';
import {
  changedAt,
  conflictGroups,
  formatCursor,
  formatItem,
  type Group,
  groupOf,
  historyGroups,
  parseCursor,
  parseItem,
  refusedGroups,
  type RefusedOfItem,
  type Stated,
} from './item-group.ts';

const PAGE = 25;

/** For an item of which nothing can be read. */
const KIND_IN: Record<Contents, ItemKind> = {
  events: 'event',
  tasks: 'task',
  notes: 'note',
  contacts: 'contact',
};

type ItemPlain = Extract<Plain, { kind: 'item' }>;

/** Opens items for one answer, and derives the keys of each collection once. */
export class ItemReader {
  readonly #db: Database;
  readonly #keys = new Map<Id, Promise<CollectionKeys>>();
  readonly #collections = new Map<Id, Promise<ItemCollection>>();

  constructor(db: Database) {
    this.#db = db;
  }

  #keysOf(collection: Id): Promise<CollectionKeys> {
    let keys = this.#keys.get(collection);
    if (keys === undefined) {
      const roots = rootsOf(this.#db, collection);
      if (roots === null) throw new Error('a collection without roots');
      this.#keys.set(collection, keys = collectionKeys(roots));
    }
    return keys;
  }

  async open(collection: Id, rev: Position): Promise<ItemPlain> {
    const keys = await this.#keysOf(collection);
    return await openContent(this.#db, { keys }, rev, 'item');
  }

  async openRefused(collection: Id, rev: Position): Promise<ItemPlain> {
    const found = loadRefused(this.#db, rev);
    if (found === null) throw new Error('a refused edit is missing');
    const keys = await this.#keysOf(collection);
    // An entry of this type is always an item.
    return await openRevision(keys, found.revision) as ItemPlain;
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

  /** What the item is called: by what is shown, or by the last version that had content. */
  async #lastBody(group: Group): Promise<string | null> {
    const { collection, versions, refused } = group;
    const last = versions.find(({ kind }) => kind === 'item');
    if (last !== undefined) return (await this.open(collection, last.rev)).body;
    if (refused.length === 0) return null;
    return (await this.openRefused(collection, refused[0].rev)).body;
  }

  async ref(group: Group): Promise<ItemRef> {
    const body = await this.#lastBody(group);
    const collection = await this.#collection(group.collection, group.removed);
    return {
      id: formatItem(group),
      kind: (body === null ? null : kindOf(body)) ??
        KIND_IN[collection.contents[0]],
      title: body === null ? null : contentOf(body).title,
      date: body === null ? null : timeOf(body)?.date ?? null,
      collection,
      changedAt: changedAt(group),
    };
  }

  async conflict(group: Group): Promise<ConflictItem> {
    const settings = readSettings(this.#db);
    const competing = group.versions.filter(({ since }) => since !== null)
      .map((one) => this.#deletion(one, settings));
    return {
      ...await this.ref(group),
      competing: competing.length,
      ...firstDeletion(competing),
    };
  }

  async refused({ group, edit }: RefusedOfItem): Promise<RefusedView> {
    const { rev, collection, time } = edit;
    const { body } = await this.openRefused(collection, rev);
    return {
      item: await this.ref(group),
      version: rev,
      time: timeOf(body),
      refusedAt: time,
      ...this.#aboutRefused(edit),
    };
  }

  #aboutRefused({ account, device, learned }: RefusedEdit) {
    const person = account === null ? null : personById(this.#db, account);
    return {
      deletedAt: deletedAt(learned, readSettings(this.#db)),
      person: person ? refOf(person) : null,
      device: deviceNamed(this.#db, device),
    };
  }

  #deletion({ rev, since }: Stated, settings: Settings): Deletion {
    const state = clearState(this.#db, rev);
    if (state === null || since === null) throw new Error('no conflict');
    return state === 'ready'
      ? { deletedAt: deletedAt(since, settings), waitsFor: null }
      : { deletedAt: null, waitsFor: state };
  }

  async #version(
    { collection }: Group,
    one: Stated,
    settings: Settings,
  ): Promise<WithBody> {
    const { rev, state, kind, home, time } = one;
    const body = kind === 'item'
      ? (await this.open(collection, rev)).body
      : null;
    const recorded = {
      id: rev,
      recordedBy: home === 1 ? 'home' as const : 'away' as const,
      recordedAt: time,
    };
    const content = body === null ? null : contentOf(body);
    const version: Version = state === 'competing'
      ? {
        ...recorded,
        state,
        content: content!,
        ...this.#deletion(one, settings),
      }
      : { ...recorded, state, content };
    return { version, body };
  }

  async #refusedVersion(edit: RefusedEdit): Promise<WithBody> {
    const { rev, collection, time, here } = edit;
    const { body } = await this.openRefused(collection, rev);
    const version: Version = {
      id: rev,
      state: 'refused',
      recordedBy: here ? 'home' : 'away',
      recordedAt: time,
      content: contentOf(body),
      ...this.#aboutRefused(edit),
    };
    return { version, body };
  }

  async view(
    group: Group,
    clockDifference: number | null,
  ): Promise<ItemView> {
    const settings = readSettings(this.#db);
    const undecided: WithBody[] = [];
    const replaced: WithBody[] = [];
    for (const one of group.versions) {
      const list = one.state === 'replaced' ? replaced : undecided;
      list.push(await this.#version(group, one, settings));
    }
    for (const edit of group.refused) {
      undecided.push(await this.#refusedVersion(edit));
    }
    const bodies = undecided.flatMap(({ body }) => body ?? []);
    return {
      ...await this.ref(group),
      versions: [...undecided, ...replaced].map(({ version }) => version),
      otherDifferences: hasOtherDifferences(bodies),
      clockDifference,
    };
  }
}

type WithBody = { version: Version; body: string | null };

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
  const conflicts: ConflictItem[] = [];
  for (const group of conflictGroups(db)) {
    conflicts.push(await reader.conflict(group));
  }
  const refused: RefusedView[] = [];
  for (const one of refusedGroups(db)) refused.push(await reader.refused(one));
  return {
    conflicts,
    refused,
    unreadable: await listUnreadable(db),
    recent: await historyPage(db, null),
  };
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

/** What is restored: a version, or an edit that never became one. */
type Chosen = {
  object: string;
  tag: string | null;
  /** What it replaces when it has to get a new name. */
  basis: Basis;
  content: ItemPlain;
};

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
    if (!isSeen) throw new Refusal('changed');
    const reader = new ItemReader(db);
    const chosen = await choose(reader, group, version);
    const goal = await goalOf(db, reader, collection, chosen);
    const entry = storedCollection(db, collection);
    const keys = await collectionKeys(entry);
    const time = store.clock();
    const draft = new Draft(store.run, db);
    await draft.seal(keys, {
      collection,
      key: sealingKey(db, { ...entry, id: collection, access: 'write' }),
      replaces: joinBases(goal.basis, basisOf(undecided, 'competing')),
      time,
    }, { ...chosen.content, name: goal.name });
    store.commit(() => {
      applyDraft(store, db, draft, time);
      // It is a version now. For one that was a version already there is nothing to delete.
      deleteRefused(db, version);
    });
    const object = await nameObject(keys.index, goal.name);
    return formatItem({ collection, object });
  });
}

async function choose(
  reader: ItemReader,
  { collection, versions, refused }: Group,
  version: string,
): Promise<Chosen> {
  const edit = refused.find(({ rev }) => rev === version);
  if (edit !== undefined) {
    return {
      object: edit.object,
      tag: edit.uidTag,
      basis: { direct: [], older: [] },
      content: await reader.openRefused(collection, version),
    };
  }
  const found = versions.find(({ rev }) => rev === version);
  if (found === undefined) throw new Refusal('changed');
  if (found.kind !== 'item') throw new Refusal('bad_request');
  return {
    object: found.object,
    tag: found.uid_tag,
    basis: { direct: [found.mark], older: splitMarks(found.replaces) },
    content: await reader.open(collection, version),
  };
}

/**
 * Where a restored item goes: to the item that has its UID now, else to its old name, else to a new one, because
 * another item has that name (7.4).
 */
async function goalOf(
  db: Database,
  reader: ItemReader,
  collection: Id,
  { object, tag, basis, content: { name, contentType } }: Chosen,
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
  return { name: `${newId()}.${ending}`, basis };
}

function basisOf(versions: readonly Stated[], state: Stated['state']): Basis {
  const found = versions.filter((one) => one.state === state);
  return {
    direct: found.map(({ mark }) => mark),
    older: found.flatMap(({ replaces }) => splitMarks(replaces)),
  };
}

/** For good. What apps see does not change. */
export async function dropRefused(
  store: Store,
  item: string,
  version: string,
): Promise<void> {
  await store.write((db) => {
    const { refused } = groupIn(db, item);
    if (!refused.some(({ rev }) => rev === version)) {
      throw new Refusal('not_found');
    }
    store.commit(() => deleteRefused(db, version), { urgent: true });
    return Promise.resolve();
  });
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
