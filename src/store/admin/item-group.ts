// All versions that belong to one event, task or contact, also those that were filed under another name. See the
// Home-Facade API, sections 7.2 to 7.4.
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import type { Version as VersionView } from '#altay/admin/types.ts';
import { isId } from '#altay/crypto/ids.ts';
import { type Database, row, rows } from '../database.ts';
import { isRemoved } from '../import.ts';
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
};

export type Stated = VersionRow & { state: VersionView['state'] };

export type Group = ItemKey & {
  /** Its calendar was removed. */
  removed: boolean;
  /** In the order in which they are shown. */
  versions: Stated[];
  changedAt: number;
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
      WHERE runs.run = substr(r.rev, 1, 26)) AS home
  FROM revisions r`;

/** `null` when there is no such item. A hidden one is a part of the visible one with its UID (7.3). */
export function groupOf(db: Database, key: ItemKey): Group | null {
  const { collection } = key;
  if (isRemoved(db, collection)) return removedGroup(db, key);
  const asked = objectRow(db, collection, key.object);
  if (asked === undefined) return null;
  const isHidden = asked.visible === 0 && asked.uid_tag !== null;
  const main = isHidden ? visibleWith(db, collection, asked.uid_tag) : asked;
  if (main === undefined) throw new Error('nothing is shown for this UID');
  const objects = [
    main.object,
    ...hiddenWith(db, collection, visibleRev(main) && main.uid_tag),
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
  if (own.length === 0) return null;
  const versions = [...all.values()].map((one): Stated => {
    const competes = one.kind === 'item' && objects.includes(one.object) &&
      !isReplaced(db, collection, one);
    const state = one.rev === main.shown
      ? 'shown'
      : competes
      ? 'competing'
      : 'replaced';
    return { ...one, state };
  });
  return toGroup({ collection, object: main.object }, false, versions);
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
  return versions.length === 0 ? null : toGroup(key, true, versions);
}

const STATES: VersionView['state'][] = ['shown', 'competing', 'replaced'];

function toGroup(key: ItemKey, removed: boolean, versions: Stated[]): Group {
  versions.sort((a, b) =>
    STATES.indexOf(a.state) - STATES.indexOf(b.state) || b.time - a.time ||
    (a.rev < b.rev ? 1 : -1)
  );
  const changedAt = Math.max(...versions.map(({ time }) => time));
  return { ...key, removed, versions, changedAt };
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

function isReplaced(
  db: Database,
  collection: Id,
  { mark, rev }: VersionRow,
): boolean {
  return row(
    db,
    'SELECT 1 FROM replaces WHERE collection = ? AND mark = ? AND rev <> ?',
    collection,
    mark,
    rev,
  ) !== undefined;
}

/** Items with competing versions, the latest change first. Opens nothing. */
export function conflictGroups(db: Database): Group[] {
  const found = rows<ItemKey>(
    db,
    `SELECT r.collection, r.object FROM revisions r
       JOIN objects o ON o.collection = r.collection AND o.object = r.object
     WHERE r.place = 'held' AND r.kind = 'item' AND r.rev <> o.shown
       AND NOT EXISTS (SELECT 1 FROM replaces x
         WHERE x.collection = r.collection AND x.mark = r.mark
           AND x.rev <> r.rev)
     UNION SELECT collection, object FROM objects
     WHERE visible = 0 AND uid_tag IS NOT NULL`,
  );
  const groups = new Map<string, Group>();
  for (const key of found) {
    const group = groupOf(db, key);
    if (group !== null) groups.set(formatItem(group), group);
  }
  return [...groups.values()].sort((a, b) => b.changedAt - a.changedAt);
}

export type Place = { changed: number } & ItemKey;

/** Items with more than one kept version, the latest change first, after `after`. */
export function historyGroups(
  db: Database,
  after: Place | null,
  most: number,
): { groups: Group[]; next: Place | null } {
  const groups: Group[] = [];
  let last = after;
  while (true) {
    const found = historyRows(db, last, most);
    for (const place of found) {
      last = place;
      const group = groupOf(db, place);
      if (group === null || group.versions.length < 2) continue;
      if (livesElsewhere(db, group)) continue;
      groups.push(group);
      if (groups.length === most) return { groups, next: place };
    }
    if (found.length < most) return { groups, next: null };
  }
}

/** Possible ones: an object can also replace versions of other objects, and those may be gone already. */
function historyRows(
  db: Database,
  after: Place | null,
  most: number,
): Place[] {
  const { changed, collection, object } = after ??
    { changed: Number.MAX_SAFE_INTEGER, collection: '', object: '' };
  return rows(
    db,
    `WITH members AS (
       SELECT collection, object, object AS member FROM objects
       WHERE shown IS NOT NULL AND (visible = 1 OR uid_tag IS NULL)
       UNION ALL
       SELECT h.collection, v.object, h.object FROM objects h
       JOIN objects v ON v.collection = h.collection
         AND v.uid_tag = h.uid_tag AND v.visible = 1
       WHERE h.visible = 0 AND h.uid_tag IS NOT NULL
     ), items AS (
       SELECT m.collection, m.object, max(r.time) AS changed,
         count(*) > 1 OR max(r.replaces) <> '' AS several
       FROM members m JOIN revisions r
         ON r.collection = m.collection AND r.object = m.member
       WHERE r.place = 'held' AND r.kind <> 'props'
       GROUP BY m.collection, m.object
       UNION ALL
       SELECT collection, object, max(time), count(*) > 1 FROM revisions
       WHERE place = 'removed' AND kind <> 'props'
       GROUP BY collection, object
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
