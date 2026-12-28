// All versions that belong to one event, task or contact, also those that were filed under another name. See the
// Home-Facade API, sections 7.2 to 7.4.
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import type { Version as VersionView } from '#altay/admin/types.ts';
import { isId } from '#altay/crypto/ids.ts';
import { type Database, row, rows } from '../database.ts';
import { isRemoved } from '../import.ts';
import { listRefused, type RefusedEdit } from '../refused.ts';
import {
  type ObjectRow,
  objectRow,
  splitMarks,
  visibleRev,
} from '../revisions.ts';

export type ItemKey = { collection: Id; object: string };

export type VersionRow = {
  rev: Position;
  object: string;
  kind: 'item' | 'deleted';
  time: number;
  mark: Mark;
  replaces: string;
  uid_tag: string | null;
  home: 0 | 1;
  /** When Home learned that it has lost. `null` for all that are not `competing`. */
  since: number | null;
};

export type State = Exclude<VersionView['state'], 'refused'>;
export type Stated = VersionRow & { state: State };

export type Group = ItemKey & {
  /** Its calendar was removed. */
  removed: boolean;
  /** In the order in which they are shown. Empty when only a refused edit is left of the item. */
  versions: Stated[];
  /** Edits that apps have lost with 412. No version depends on them (amendment 14). */
  refused: RefusedEdit[];
};

export function formatItem({ collection, object }: ItemKey): string {
  return `${collection}-${object}`;
}

/** `null` for everything that `formatItem` cannot have made. */
export function parseItem(text: string): ItemKey | null {
  const [collection, object, ...rest] = text.split('-');
  return object !== undefined && rest.length === 0 && isId(collection) &&
      isId(object)
    ? { collection, object }
    : null;
}

const VERSION = `SELECT r.rev, r.object, r.kind, r.time, r.mark, r.replaces,
    r.uid_tag, EXISTS (SELECT 1 FROM runs
      WHERE runs.run = substr(r.rev, 1, 26)) AS home,
    (SELECT since FROM conflicts WHERE conflicts.rev = r.rev) AS since
  FROM revisions r`;

/** The object that stands for the item: a hidden one is a part of the visible one with its UID (7.3). */
function mainObject(
  db: Database,
  collection: Id,
  object: string,
): ObjectRow | undefined {
  const found = objectRow(db, collection, object);
  if (found?.shown === null) {
    return visibleOverLoose(db, collection, object) ?? found;
  }
  const isHidden = found?.visible === 0 && found.uid_tag !== null;
  if (!isHidden) return found;
  const main = visibleWith(db, collection, found.uid_tag);
  if (main === undefined) throw new Error('nothing is shown for this UID');
  return main;
}

/**
 * Names that show nothing, because a deleted conflict had replaced what is there (7.5), each with its latest versions.
 * No held version replaces these, so only here they can be found. `tag` is of the UID, for a deletion of the version
 * before it.
 */
const LOOSE = `SELECT o.collection, o.object, r.time, coalesce(r.uid_tag,
    (SELECT i.uid_tag FROM revisions i WHERE i.collection = r.collection
       AND i.object = r.object AND i.place = 'held' AND i.kind = 'item'
     ORDER BY i.time DESC, i.id DESC LIMIT 1)) AS tag
  FROM objects o
  JOIN revisions r ON r.collection = o.collection AND r.object = o.object
  WHERE o.shown IS NULL AND r.place = 'held' AND r.kind <> 'props'
    AND NOT EXISTS (SELECT 1 FROM replaces x
      WHERE x.collection = r.collection AND x.mark = r.mark AND x.rev <> r.rev)`;

/** The visible item that such a name belongs to by its UID, if any. */
function visibleOverLoose(
  db: Database,
  collection: Id,
  object: string,
): ObjectRow | undefined {
  return row<ObjectRow>(
    db,
    `SELECT v.* FROM (${LOOSE} AND o.collection = ? AND o.object = ?) l
     JOIN objects v ON v.collection = l.collection AND v.uid_tag = l.tag
       AND v.visible = 1
     ORDER BY l.time DESC, v.object LIMIT 1`,
    collection,
    object,
  );
}

/** Such names that belong to this visible item. */
function looseWith(db: Database, collection: Id, tag: string | null): string[] {
  return rows<{ object: string }>(
    db,
    `SELECT DISTINCT object FROM (${LOOSE} AND o.collection = ?)
     WHERE tag = ? ORDER BY object`,
    collection,
    tag,
  ).map(({ object }) => object);
}

/** The item that a refused edit belongs to now: the one with its UID, or else with its name. */
function itemOfRefused(
  db: Database,
  { collection, object, uidTag }: RefusedEdit,
): string {
  return (visibleWith(db, collection, uidTag) ??
    mainObject(db, collection, object))?.object ?? object;
}

type RefusedByItem = ReadonlyMap<string, RefusedEdit[]>;

/** Of one collection or of all, each list with the latest first. */
function refusedByItem(db: Database, collection?: Id): RefusedByItem {
  const edits = listRefused(db, collection)
    .sort((a, b) => b.time - a.time || (a.rev < b.rev ? 1 : -1));
  return Map.groupBy(edits, (edit) =>
    formatItem({
      collection: edit.collection,
      object: itemOfRefused(db, edit),
    }));
}

/** `null` when there is no such item. */
export function groupOf(
  db: Database,
  key: ItemKey,
  byItem: RefusedByItem = refusedByItem(db, key.collection),
): Group | null {
  const { collection } = key;
  if (isRemoved(db, collection)) return removedGroup(db, key);
  const main = mainObject(db, collection, key.object);
  if (main === undefined) return refusedGroup(key, byItem);
  const tag = visibleRev(main) && main.uid_tag;
  const objects = [
    main.object,
    ...hiddenWith(db, collection, tag),
    ...looseWith(db, collection, tag),
  ];
  const own = objects.flatMap((object) =>
    rows<VersionRow>(
      db,
      `${VERSION} WHERE r.collection = ? AND r.object = ? AND r.place = 'held'
         AND r.kind <> 'props'`,
      collection,
      object,
    )
  );
  const all = new Map(own.map((one) => [one.rev, one]));
  // Versions that lost their name, as after a rename.
  for (const mark of new Set(own.flatMap((one) => splitMarks(one.replaces)))) {
    const older = row<VersionRow>(
      db,
      `${VERSION} WHERE r.collection = ? AND r.mark = ? AND r.place = 'held'`,
      collection,
      mark,
    );
    if (older !== undefined) all.set(older.rev, older);
  }
  if (own.length === 0) return refusedGroup(key, byItem);
  const versions = [...all.values()].map((one): Stated => {
    const state = one.rev === main.shown
      ? 'shown'
      : one.since !== null
      ? 'competing'
      : 'replaced';
    return { ...one, state };
  });
  const item = { collection, object: main.object };
  const refused = byItem.get(formatItem(item)) ?? [];
  return { ...item, removed: false, versions: inOrder(versions), refused };
}

/** The clean-up has removed the item, but not yet the edit that was refused. */
function refusedGroup(key: ItemKey, byItem: RefusedByItem): Group | null {
  const refused = byItem.get(formatItem(key));
  return refused === undefined
    ? null
    : { ...key, removed: false, versions: [], refused };
}

/** Nothing is shown there any more. */
function removedGroup(db: Database, key: ItemKey): Group | null {
  const versions = rows<VersionRow>(
    db,
    `${VERSION} WHERE r.collection = ? AND r.object = ? AND r.place = 'removed'
       AND r.kind <> 'props'`,
    key.collection,
    key.object,
  ).map((one): Stated => ({ ...one, state: 'replaced' }));
  return versions.length === 0
    ? null
    : { ...key, removed: true, versions: inOrder(versions), refused: [] };
}

const STATES: State[] = ['shown', 'competing', 'replaced'];

function inOrder(versions: Stated[]): Stated[] {
  return versions.sort((a, b) =>
    STATES.indexOf(a.state) - STATES.indexOf(b.state) || b.time - a.time ||
    (a.rev < b.rev ? 1 : -1)
  );
}

/** The latest version, or the latest refused edit when nothing else is left. */
export function changedAt({ versions, refused }: Group): number {
  const all = versions.length > 0 ? versions : refused;
  return Math.max(...all.map(({ time }) => time));
}

function visibleWith(db: Database, collection: Id, tag: string | null) {
  return row<ObjectRow>(
    db,
    `SELECT * FROM objects
     WHERE collection = ? AND uid_tag = ? AND visible = 1`,
    collection,
    tag,
  );
}

function hiddenWith(
  db: Database,
  collection: Id,
  tag: string | null,
): string[] {
  return rows<{ object: string }>(
    db,
    `SELECT object FROM objects
     WHERE collection = ? AND uid_tag = ? AND visible = 0 ORDER BY object`,
    collection,
    tag,
  ).map(({ object }) => object);
}

/** Items with a competing version, the latest change first. Opens nothing. */
export function conflictGroups(db: Database): Group[] {
  const found = rows<ItemKey>(
    db,
    `SELECT DISTINCT r.collection, r.object FROM conflicts c
     JOIN revisions r ON r.rev = c.rev WHERE r.kind = 'item'`,
  );
  const byItem = refusedByItem(db);
  const groups = new Map<string, Group>();
  for (const key of found) {
    const group = groupOf(db, key, byItem);
    if (group !== null) groups.set(formatItem(group), group);
  }
  return [...groups.values()].sort((a, b) => changedAt(b) - changedAt(a));
}

export type RefusedOfItem = { group: Group; edit: RefusedEdit };

/** All of them, the latest first, each with the item that it belongs to now. Opens nothing. */
export function refusedGroups(db: Database): RefusedOfItem[] {
  const byItem = refusedByItem(db);
  return [...byItem.keys()].flatMap((item) => {
    const group = groupOf(db, parseItem(item)!, byItem)!;
    return group.refused.map((edit) => ({ group, edit }));
  }).sort((a, b) => b.edit.time - a.edit.time);
}

export type Place = { changed: number } & ItemKey;

/** Items with a kept version that is not shown, the latest change first, after `after`. */
export function historyGroups(
  db: Database,
  after: Place | null,
  most: number,
): { groups: Group[]; next: Place | null } {
  const groups: Group[] = [];
  const byItem = refusedByItem(db);
  let last = after;
  while (true) {
    const found = historyRows(db, last, most);
    for (const place of found) {
      last = place;
      const group = groupOf(db, place, byItem);
      if (group === null || !hasHistory(group)) continue;
      if (livesElsewhere(db, group)) continue;
      groups.push(group);
      if (groups.length === most) return { groups, next: place };
    }
    if (found.length < most) return { groups, next: null };
  }
}

/** Alone, only a version with content that nobody sees is worth a line. */
function hasHistory({ removed, versions }: Group): boolean {
  if (versions.length !== 1) return versions.length > 1;
  const [{ state, kind }] = versions;
  return !removed && state === 'replaced' && kind === 'item';
}

/** The versions and the time of an item are the ones that `groupOf` finds, or the pages would be out of order. */
function historyRows(
  db: Database,
  after: Place | null,
  most: number,
): Place[] {
  const { changed, collection, object } = after ??
    { changed: Number.MAX_SAFE_INTEGER, collection: '', object: '' };
  return rows(
    db,
    `WITH loose AS (${LOOSE}), members AS (
       SELECT collection, object, object AS member FROM objects
       WHERE shown IS NOT NULL AND (visible = 1 OR uid_tag IS NULL)
       UNION ALL
       SELECT h.collection, v.object, h.object FROM objects h
       JOIN objects v ON v.collection = h.collection
         AND v.uid_tag = h.uid_tag AND v.visible = 1
       WHERE h.visible = 0 AND h.uid_tag IS NOT NULL
       UNION
       SELECT l.collection, coalesce(v.object, l.object), l.object FROM loose l
       LEFT JOIN objects v ON v.collection = l.collection
         AND v.uid_tag = l.tag AND v.visible = 1
     ), own AS (
       SELECT m.collection, m.object, r.rev, r.time
       FROM members m JOIN revisions r
         ON r.collection = m.collection AND r.object = m.member
       WHERE r.place = 'held' AND r.kind <> 'props'
     ), versions AS (
       SELECT collection, object, rev, time FROM own
       UNION
       SELECT o.collection, o.object, r.rev, r.time
       FROM own o JOIN replaces x ON x.rev = o.rev
       JOIN revisions r ON r.collection = x.collection AND r.mark = x.mark
       WHERE r.place = 'held'
       UNION ALL
       SELECT collection, object, rev, time FROM revisions
       WHERE place = 'removed' AND kind <> 'props'
     ), items AS (
       SELECT collection, object, max(time) AS changed, count(*) > 1
         OR (collection, object) IN (SELECT collection, object FROM loose)
         AS several
       FROM versions GROUP BY collection, object
     )
     SELECT collection, object, changed FROM items
     WHERE several AND (changed < ? OR changed = ?
       AND (collection, object) > (?, ?))
     ORDER BY changed DESC, collection, object LIMIT ?`,
    changed,
    changed,
    collection,
    object,
    most,
  );
}

/** An old name of something that has another name now. Its versions are in the history of the new one. */
function livesElsewhere(
  db: Database,
  { collection, removed, versions }: Group,
): boolean {
  if (removed || versions[0].kind !== 'deleted') return false;
  const tag = versions.find(({ kind }) => kind === 'item')?.uid_tag ?? null;
  return visibleWith(db, collection, tag) !== undefined;
}

export function formatCursor({ changed, ...key }: Place): string {
  return `${changed}-${formatItem(key)}`;
}

export function parseCursor(text: string): Place | null {
  const [, digits, rest] = /^(\d{1,16})-(.*)$/.exec(text) ?? [];
  const changed = Number(digits);
  const key = rest === undefined ? null : parseItem(rest);
  return key !== null && Number.isSafeInteger(changed)
    ? { changed, ...key }
    : null;
}
