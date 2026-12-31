// Writes of apps. See the Home-Facade API, sections 7.1, 11.2 and 12.1.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Plain, Props } from '#altay/contract/revision.ts';
import type { Condition, Ref, Result } from '#altay/contract/vault.ts';
import { TooLargeError } from '#altay/crypto/errors.ts';
import { type EtagContent, formatEtag, parseEtag } from '#altay/crypto/etag.ts';
import { writePlain } from '#altay/crypto/header.ts';
import { markOf } from '#altay/crypto/ids.ts';
import { isItemName, nameObject, uidTag } from '#altay/crypto/tags.ts';
import { type Database, row } from './database.ts';
import { applyDraft, Draft } from './draft.ts';
import {
  type Device,
  findPlace,
  type Open,
  openContent,
  sealingKey,
} from './place.ts';
import {
  basisOfEtag,
  basisOfShown,
  isKnown,
  joinBases,
  objectRow,
  splitMarks,
  visibleRev,
} from './revisions.ts';
import { StorageFullError, type Store } from './store.ts';
import { isCurrent } from './token.ts';

export type ItemContent = Omit<
  Extract<Plain, { kind: 'item' }>,
  'kind' | 'name'
>;

/** Turns the errors that an app can cause or must know about into results. */
export async function toResult(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StorageFullError) return { kind: 'storage-full' };
    if (error instanceof TooLargeError) return { kind: 'too-large' };
    throw error;
  }
}

/** Runs `work` alone, after checking against the stored record that the device may write there. */
function writing(
  store: Store,
  device: Device,
  paths: string[],
  work: (db: Database, ...places: Open[]) => Promise<Result>,
): Promise<Result> {
  return toResult(() =>
    store.write(async (db) => {
      const places: Open[] = [];
      for (const path of paths) {
        const place = await findPlace(db, device, path);
        if (typeof place === 'string') return { kind: 'not-found' };
        places.push(place);
      }
      if (places.some(({ entry }) => entry.access !== 'write')) {
        return { kind: 'read-only' };
      }
      return await work(db, ...places);
    })
  );
}

/** Can this be sealed at all? False for text that UTF-8 cannot hold. */
export function isSealable(plain: Plain): boolean {
  try {
    writePlain(plain);
    return true;
  } catch {
    return false;
  }
}

type Shown = { rev: Position; etag: string; tag: string | null };

/** What apps see under this name now. */
function shownAt(db: Database, collection: Id, object: string): Shown | null {
  const found = objectRow(db, collection, object);
  const rev = visibleRev(found);
  return rev === null
    ? null
    : { rev, etag: etagOf(db, rev), tag: found!.uid_tag };
}

/** The ETag of a stored revision, without opening it. */
export function etagOf(db: Database, rev: Position): string {
  const { replaces } = row<{ replaces: string }>(
    db,
    'SELECT replaces FROM revisions WHERE rev = ?',
    rev,
  )!;
  return formatEtag({ rev, replaces: splitMarks(replaces) });
}

/**
 * Section 11.2. `accepted`: the edit is based on what is shown. An ETag: on a version that this node
 * does not have. If several are named, the first such one counts, and the others stay candidates.
 */
export async function judge(
  store: Store,
  db: Database,
  collection: Id,
  shown: Shown | null,
  { match, noneMatch, token }: Condition,
): Promise<'accepted' | 'refused' | EtagContent> {
  if (token !== undefined && !isCurrent(store, db, collection, token)) {
    return 'refused';
  }
  if (
    shown !== null && noneMatch !== undefined &&
    (noneMatch === '*' || noneMatch.includes(shown.etag))
  ) return 'refused';
  if (match === undefined) return 'accepted';
  if (match === '*') return shown === null ? 'refused' : 'accepted';
  if (shown !== null && match.includes(shown.etag)) return 'accepted';
  for (const etag of match) {
    const named = parseEtag(etag);
    if (named === null) continue;
    const mark = await markOf(named.rev);
    if (!isKnown(db, collection, named.rev, mark)) return named;
  }
  return 'refused';
}

/** The visible item with this UID, apart from the given objects. */
function holderOfUid(
  db: Database,
  collection: Id,
  tag: string | null,
  except: string[],
): Position | null {
  if (tag === null) return null;
  const found = row<{ object: string; shown: Position }>(
    db,
    `SELECT object, shown FROM objects
     WHERE collection = ? AND uid_tag = ? AND visible = 1`,
    collection,
    tag,
  );
  return found === undefined || except.includes(found.object)
    ? null
    : found.shown;
}

async function uidConflict(
  db: Database,
  place: Open,
  rev: Position,
): Promise<Result> {
  const { name } = await openContent(db, place, rev, 'item');
  return { kind: 'uid-conflict', name };
}

export function putItem(
  store: Store,
  device: Device,
  { path, name }: Ref,
  content: ItemContent,
  when: Condition,
): Promise<Result> {
  return writing(store, device, [path], async (db, place) => {
    const { entry: { id }, keys } = place;
    const object = await nameObject(keys.index, name);
    const shown = shownAt(db, id, object);
    const verdict = await judge(store, db, id, shown, when);
    if (verdict === 'refused') return { kind: 'precondition-failed' };
    if (verdict === 'accepted') {
      const { uid } = content;
      const tag = uid === null ? null : await uidTag(keys.index, uid);
      const other = holderOfUid(db, id, tag, [object]);
      if (other !== null) return await uidConflict(db, place, other);
      if (shown !== null && shown.tag !== tag) return { kind: 'uid-changed' };
    }
    const basis = verdict === 'accepted'
      ? basisOfShown(db, id, object)
      : await basisOfEtag(verdict);
    const time = store.clock();
    const draft = new Draft(store, db);
    const { revision } = await draft.seal(keys, {
      collection: id,
      key: sealingKey(db, place.entry),
      replaces: joinBases(basis),
      time,
    }, { kind: 'item', name, ...content });
    store.commit(() => applyDraft(store, db, draft, time));
    return {
      kind: 'ok',
      etag: formatEtag(revision),
      created: shown === null,
    };
  });
}

export function removeItem(
  store: Store,
  device: Device,
  { path, name }: Ref,
  when: Condition,
): Promise<Result> {
  return writing(store, device, [path], async (db, place) => {
    const { entry: { id }, keys } = place;
    const object = await nameObject(keys.index, name);
    const shown = shownAt(db, id, object);
    const verdict = await judge(store, db, id, shown, when);
    if (verdict === 'refused') return { kind: 'precondition-failed' };
    if (verdict === 'accepted' && shown === null) return { kind: 'not-found' };
    const basis = verdict === 'accepted'
      ? basisOfShown(db, id, object)
      : await basisOfEtag(verdict);
    const time = store.clock();
    const draft = new Draft(store, db);
    await draft.seal(keys, {
      collection: id,
      key: sealingKey(db, place.entry),
      replaces: joinBases(basis),
      time,
    }, { kind: 'deleted', name });
    store.commit(() => applyDraft(store, db, draft, time), { urgent: true });
    return { kind: 'ok', etag: null, created: false };
  });
}

export function changeProps(
  store: Store,
  device: Device,
  path: string,
  change: Partial<Props>,
): Promise<Result> {
  return writing(
    store,
    device,
    [path],
    (db, place) => writeProps(store, db, place, change),
  );
}

/** Within a write, by someone who may do it. The components never change. */
export async function writeProps(
  store: Store,
  db: Database,
  place: Open,
  change: Partial<Props>,
): Promise<Result> {
  const old = await openContent(db, place, place.propsRev, 'props');
  return await storeProps(store, db, place, {
    ...old.props,
    ...change,
    components: old.props.components,
  });
}

/** Within a write. They take the place of all that are here, also when none of those can be shown. */
export async function storeProps(
  store: Store,
  db: Database,
  { entry, keys, propsObject }: Pick<Open, 'entry' | 'keys' | 'propsObject'>,
  props: Props,
): Promise<Result> {
  const plain = { kind: 'props', props } as const;
  if (!isSealable(plain)) return { kind: 'invalid-data' };
  const time = store.clock();
  const draft = new Draft(store, db);
  await draft.seal(keys, {
    collection: entry.id,
    key: sealingKey(db, entry),
    replaces: joinBases(basisOfShown(db, entry.id, propsObject)),
    time,
  }, plain);
  store.commit(() => applyDraft(store, db, draft, time));
  return { kind: 'ok', etag: null, created: false };
}

/** Between collections: the new item, then the deletion. Within one it is a rename: the other way round. */
export function moveItem(
  store: Store,
  device: Device,
  from: Ref,
  to: Ref,
  when: Condition,
  overwrite: boolean,
): Promise<Result> {
  if (!isItemName(from.name)) return Promise.resolve({ kind: 'not-found' });
  if (!isItemName(to.name)) return Promise.resolve({ kind: 'invalid-data' });
  const paths = [from.path, to.path];
  return writing(store, device, paths, async (db, source, target) => {
    const [fromId, toId] = [source.entry.id, target.entry.id];
    const fromObject = await nameObject(source.keys.index, from.name);
    const toObject = await nameObject(target.keys.index, to.name);
    const moved = shownAt(db, fromId, fromObject);
    // A version that is not here cannot be moved from here.
    if (await judge(store, db, fromId, moved, when) !== 'accepted') {
      return { kind: 'precondition-failed' };
    }
    if (moved === null) return { kind: 'not-found' };
    if (source.entry.type !== target.entry.type) {
      return { kind: 'invalid-data' };
    }
    const rename = fromId === toId;
    if (rename && fromObject === toObject) return { kind: 'exists' };
    const there = shownAt(db, toId, toObject);
    if (there !== null && !overwrite) return { kind: 'exists' };
    const item = await openContent(db, source, moved.rev, 'item');
    const tag = item.uid === null
      ? null
      : await uidTag(target.keys.index, item.uid);
    const except = rename ? [fromObject, toObject] : [toObject];
    const other = holderOfUid(db, toId, tag, except);
    if (other !== null) return await uidConflict(db, target, other);
    // Replacing an item is an update of it, which may not change its UID (5.3).
    if (there !== null && there.tag !== tag) return { kind: 'uid-changed' };

    const oldBasis = basisOfShown(db, fromId, fromObject);
    const newBasis = basisOfShown(db, toId, toObject);
    const time = store.clock();
    const draft = new Draft(store, db);
    const remove = () =>
      draft.seal(source.keys, {
        collection: fromId,
        key: sealingKey(db, source.entry),
        replaces: joinBases(oldBasis),
        time,
      }, { kind: 'deleted', name: from.name });
    const add = () =>
      draft.seal(target.keys, {
        collection: toId,
        key: sealingKey(db, target.entry),
        replaces: rename ? joinBases(newBasis, oldBasis) : joinBases(newBasis),
        time,
      }, { ...item, name: to.name });
    if (rename) await remove();
    const { revision } = await add();
    if (!rename) await remove();
    store.commit(() => applyDraft(store, db, draft, time));
    return { kind: 'ok', etag: formatEtag(revision), created: there === null };
  });
}
