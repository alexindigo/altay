// Held revisions and what follows from them: which one is shown, hidden or replaced, and what a new
// edit replaces. See the Home-Facade API, sections 7.1 to 7.3.
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import type { Revision } from '#altay/contract/revision.ts';
import { fromBase64, toBase64 } from '#altay/crypto/bytes.ts';
import { type EtagContent, MAX_REPLACES } from '#altay/crypto/etag.ts';
import { markOf } from '#altay/crypto/ids.ts';
import { best, type Ranked } from './choose.ts';
import { type Database, row, rows, run } from './database.ts';
import { contains, hasProcessed, nextPos } from './log.ts';

/** A revision with its own mark, ready to be stored. */
export type Marked = { revision: Revision; mark: Mark };

export type Place = 'held' | 'quarantined' | 'removed';

export type ObjectRow = {
  object: string;
  pos: number;
  shown: Position | null;
  holder: Position | null;
  uid_tag: string | null;
  visible: 0 | 1;
};

export async function withMark(revision: Revision): Promise<Marked> {
  return { revision, mark: await markOf(revision.rev) };
}

/** `shared` is since when the peer has it, or `null` when it does not. */
export function insertRevision(
  db: Database,
  { revision, mark }: Marked,
  place: Place,
  shared: number | null,
): void {
  const { rev, collection, object, key, replaces, kind, time, uidTag } =
    revision;
  run(
    db,
    `INSERT INTO revisions (rev, collection, object, place, mark, key, replaces,
       kind, time, uid_tag, shared, sealed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rev,
    collection,
    object,
    place,
    mark,
    key,
    replaces.join(','),
    kind,
    time,
    uidTag,
    shared,
    fromBase64(revision.sealed),
  );
  if (place !== 'held') return;
  for (const other of new Set(replaces)) {
    run(db, 'INSERT INTO replaces VALUES (?, ?, ?)', collection, other, rev);
  }
}

type RevisionRow = Omit<Revision, 'replaces' | 'uidTag' | 'sealed'> & {
  replaces: string;
  uid_tag: string | null;
  sealed: Uint8Array<ArrayBuffer>;
};

export function loadRevision(db: Database, rev: Position): Revision | null {
  const found = row<RevisionRow>(
    db,
    `SELECT collection, object, rev, key, replaces, kind, time, uid_tag, sealed
     FROM revisions WHERE rev = ?`,
    rev,
  );
  if (found === undefined) return null;
  const { replaces, uid_tag: uidTag, sealed, ...rest } = found;
  return {
    ...rest,
    replaces: splitMarks(replaces),
    uidTag,
    sealed: toBase64(sealed),
  };
}

export function splitMarks(joined: string): Mark[] {
  return joined === '' ? [] : joined.split(',');
}

/** Stores revisions of one collection that this node now holds, and updates what apps see. Returns where. */
export function holdRevisions(
  db: Database,
  collection: Id,
  added: readonly Marked[],
  shared: number | null,
): Set<string> {
  run(db, 'INSERT OR IGNORE INTO collections (id) VALUES (?)', collection);
  for (const one of added) insertRevision(db, one, 'held', shared);
  return updateShown(
    db,
    collection,
    new Set(added.map(({ revision }) => revision.object)),
    affectedBy(added.map(({ revision }) => revision)),
  );
}

export type Affected = { objects: Set<string>; marks: Set<Mark> };

/** Where the answer can change when these revisions come or go. */
export function affectedBy(
  revisions: readonly Pick<Revision, 'object' | 'replaces'>[],
): Affected {
  return {
    objects: new Set(revisions.map(({ object }) => object)),
    marks: new Set(revisions.flatMap(({ replaces }) => replaces)),
  };
}

/**
 * The only place that decides what apps see, for writes, imports and clean-up alike. `pos` grows for
 * every object in `concerned`, and for every other one whose visible version changes. Returns all objects that were
 * looked at.
 */
export function updateShown(
  db: Database,
  collection: Id,
  concerned: ReadonlySet<string>,
  affected: Affected,
): Set<string> {
  const objects = new Set([...concerned, ...affected.objects]);
  for (const mark of affected.marks) {
    const at = objectOfMark(db, collection, mark);
    if (at !== null) objects.add(at);
  }
  const before = new Map<string, Position | null>();
  const tags = new Set<string>();
  for (const object of objects) {
    const old = objectRow(db, collection, object);
    before.set(object, visibleRev(old));
    if (old?.uid_tag) tags.add(old.uid_tag);
    const tag = chooseShown(db, collection, object, old?.pos ?? 0);
    if (tag !== null) tags.add(tag);
  }
  for (const tag of tags) chooseAmongUid(db, collection, tag, before);
  for (const [object, was] of before) {
    const now = visibleRev(objectRow(db, collection, object));
    if (now === was && !concerned.has(object)) continue;
    run(
      db,
      'UPDATE objects SET pos = ? WHERE collection = ? AND object = ?',
      nextPos(db),
      collection,
      object,
    );
  }
  return new Set(before.keys());
}

/** Section 7.2 for one object. Visible at first, if live. Returns the UID tag of a shown item. */
function chooseShown(
  db: Database,
  collection: Id,
  object: string,
  pos: number,
): string | null {
  const held = heldVersions(db, collection, object);
  const props = held.filter(({ kind }) => kind === 'props');
  const shown = best(held.filter(({ replaced }) => replaced === 0)) ??
    // Without properties a calendar would not exist, so one version of them always wins.
    best(props.filter(({ over }) => over === 0)) ?? best(props);
  const tag = shown?.kind === 'item' ? shown.uid_tag : null;
  run(
    db,
    `INSERT INTO objects (collection, object, pos, shown, holder, uid_tag, visible)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET shown = excluded.shown, holder = excluded.holder,
       uid_tag = excluded.uid_tag, visible = excluded.visible`,
    collection,
    object,
    pos,
    shown?.rev ?? null,
    shown?.rev ?? latestHeld(db, collection, object),
    tag,
    shown !== null && shown.kind !== 'deleted' ? 1 : 0,
  );
  return tag;
}

/** Section 7.3: of all shown items with this UID, only the best is visible. */
function chooseAmongUid(
  db: Database,
  collection: Id,
  tag: string,
  before: Map<string, Position | null>,
): void {
  const shown = rows<Ranked & ObjectRow>(
    db,
    `SELECT o.*, r.kind, r.time, r.rev FROM objects o
     JOIN revisions r ON r.rev = o.shown
     WHERE o.collection = ? AND o.uid_tag = ?`,
    collection,
    tag,
  );
  const winner = best(shown);
  for (const one of shown) {
    if (!before.has(one.object)) before.set(one.object, visibleRev(one));
    run(
      db,
      'UPDATE objects SET visible = ? WHERE collection = ? AND object = ?',
      one === winner ? 1 : 0,
      collection,
      one.object,
    );
  }
}

type Version = Ranked & {
  mark: Mark;
  replaces: string;
  uid_tag: string | null;
};

/** For a revision `r`: by another held one. Properties only by other ones, or a forged event could take them away. */
const OVER = `EXISTS (SELECT 1 FROM replaces x
  WHERE x.collection = r.collection AND x.mark = r.mark AND x.rev <> r.rev
    AND (r.kind <> 'props' OR EXISTS (SELECT 1 FROM revisions y
      WHERE y.rev = x.rev AND y.kind = 'props')))`;

/** Or by the mark of a deleted conflict (7.5). */
export const REPLACED = `(${OVER}
  OR EXISTS (SELECT 1 FROM cleared_marks m
    WHERE m.collection = r.collection AND m.mark = r.mark))`;

/** In order of arrival. */
function heldVersions(
  db: Database,
  collection: Id,
  object: string,
): (Version & { replaced: 0 | 1; over: 0 | 1 })[] {
  return rows(
    db,
    `SELECT r.rev, r.kind, r.time, r.mark, r.replaces, r.uid_tag,
       ${REPLACED} AS replaced, ${OVER} AS over
     FROM revisions r
     WHERE r.collection = ? AND r.object = ? AND r.place = 'held' ORDER BY r.id`,
    collection,
    object,
  );
}

function latestHeld(
  db: Database,
  collection: Id,
  object: string,
): Position | null {
  return heldVersions(db, collection, object).at(-1)?.rev ?? null;
}

function objectOfMark(db: Database, collection: Id, mark: Mark): string | null {
  return row<{ object: string }>(
    db,
    `SELECT object FROM revisions
     WHERE collection = ? AND mark = ? AND place = 'held'`,
    collection,
    mark,
  )?.object ?? null;
}

export function objectRow(
  db: Database,
  collection: Id,
  object: string,
): ObjectRow | undefined {
  return row(
    db,
    'SELECT * FROM objects WHERE collection = ? AND object = ?',
    collection,
    object,
  );
}

/** The revision that apps see here, or `null`. */
export function visibleRev(found: ObjectRow | undefined): Position | null {
  return found?.visible === 1 ? found.shown : null;
}

/** What a new edit replaces: first what it replaces directly, then what is older. */
export type Basis = { direct: Mark[]; older: Mark[] };

/**
 * Row 1 of 7.1: every revision of the object that this node holds, those of the items that a visible
 * one hides (7.3), and everything they replace.
 */
export function basisOfShown(
  db: Database,
  collection: Id,
  object: string,
): Basis {
  const held = [object, ...hiddenBy(db, collection, object)]
    .flatMap((one) => heldVersions(db, collection, one));
  const direct = held.filter(({ replaced }) => replaced === 0);
  const rest = held.filter(({ replaced }) => replaced === 1).reverse();
  return {
    direct: direct.map(({ mark }) => mark),
    older: [
      ...direct.flatMap(({ replaces }) => splitMarks(replaces)),
      ...rest.map(({ mark }) => mark),
      ...rest.flatMap(({ replaces }) => splitMarks(replaces)),
    ],
  };
}

function hiddenBy(db: Database, collection: Id, object: string): string[] {
  const own = objectRow(db, collection, object);
  if (own === undefined || own.visible === 0 || own.uid_tag === null) return [];
  return rows<{ object: string }>(
    db,
    `SELECT object FROM objects
     WHERE collection = ? AND uid_tag = ? AND visible = 0 ORDER BY object`,
    collection,
    own.uid_tag,
  ).map((other) => other.object);
}

/** Row 2 of 7.1: a version that this node does not have. Its ETag tells the rest. */
export async function basisOfEtag(etag: EtagContent): Promise<Basis> {
  return { direct: [await markOf(etag.rev)], older: etag.replaces };
}

/** At most 100 marks. The directly replaced ones of every basis come first. */
export function joinBases(...bases: Basis[]): Mark[] {
  const all = new Set([
    ...bases.flatMap(({ direct }) => direct),
    ...bases.flatMap(({ older }) => older),
  ]);
  return [...all].slice(0, MAX_REPLACES);
}

/** Does a held revision of this collection, or the mark of a deleted conflict, say that it replaces this one? */
export function isNamed(db: Database, collection: Id, mark: Mark): boolean {
  return row(
    db,
    `SELECT 1 FROM replaces WHERE collection = ?1 AND mark = ?2
     UNION ALL
     SELECT 1 FROM cleared_marks WHERE collection = ?1 AND mark = ?2`,
    collection,
    mark,
  ) !== undefined;
}

/** Row 2 of 11.2, for a version that is not the shown one: does this node know it is older? */
export function isKnown(
  db: Database,
  collection: Id,
  rev: Position,
  mark: Mark,
): boolean {
  return row(db, 'SELECT 1 FROM revisions WHERE rev = ?', rev) !== undefined ||
    isNamed(db, collection, mark) || contains(db, rev) || hasProcessed(db, rev);
}
