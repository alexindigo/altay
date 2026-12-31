// A small world for random histories in which conflicts are deleted for good: phones, one or two real stores, a link
// between them that keeps the order of the logs or not, backups, and what is known about every version ever written.
import { assert, assertEquals } from '@std/assert';
import type { Mark, Position } from '#altay/contract/ids.ts';
import type {
  ClearedMark,
  KeyringEntry,
  Revision,
} from '#altay/contract/revision.ts';
import type { Collection, Session } from '#altay/contract/vault.ts';
import { formatEtag, parseEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import { nameObject } from '#altay/crypto/tags.ts';
import { KEEP_MS } from '#altay/store/clean.ts';
import {
  allCleared,
  applyCleared,
  clearConflictsBefore,
  isCleared,
  prepareCleared,
  type PreparedCleared,
  takeCleared,
} from '#altay/store/cleared.ts';
import { choose, type Held } from '#altay/store/choose.ts';
import { rows, run } from '#altay/store/database.ts';
import {
  applyImport,
  type Arrival,
  prepareImport,
} from '#altay/store/import.ts';
import { loadRevision } from '#altay/store/revisions.ts';
import {
  asking,
  clearedIn,
  type Clock,
  DAY,
  event,
  forge,
  heldIn,
  listOf,
  login,
  open,
  type Phone,
  type TestNode,
} from './setup.ts';
import type { Random } from './random.ts';
import { requireWinner } from './clearing-truth.ts';

export type Side = 'home' | 'facade';

const NAMES = ['a', 'b', 'c'];
const UIDS = ['u', 'v', null];

/** A version that was ever written. */
export type Known = Held & {
  revision: Revision;
  /** Since when both nodes have had it: not before this. */
  met: number | null;
  /** `lost` with a node that was restored, or `expired` in the clean-up. */
  gone: 'lost' | 'expired' | null;
  /** It had expired, and then Home was put back to a time before that, without it. So nobody knows of it. */
  isForgotten?: boolean;
};

/** A version that Home deleted as a conflict: what was shown instead, and what else had its name then. */
export type Deleted = { winners: Set<Position>; others: Set<Position> };

type At = { calendar: Collection; session: Session };
type Backup = {
  file: string;
  since: Map<Position, number>;
  /** What had expired by then. */
  expired: Set<Position>;
};

export type World = {
  nodes: { home: TestNode; facade?: TestNode };
  clock: Clock;
  phone: Phone;
  entry: KeyringEntry;
  /** Does the link keep the order of the logs, as the real one does? Otherwise anything arrives at any time. */
  ordered: boolean;
  /** After so many days. */
  days: number;
  at: Partial<Record<Side, At>>;
  /** Every ETag that apps have seen, by name. */
  seen: Map<string, string[]>;
  /** What phones have from a node, with its token. */
  lists: Record<Side, Remembered[]>;
  known: Map<Position, Known>;
  deleted: Map<Position, Deleted>;
  /** Since when a version loses at Home, seen from outside: not before this. */
  since: Map<Position, number>;
  /** When that was last looked at. */
  noticed: number;
  backups: Record<Side, Backup | null>;
  /** Nothing but a full exchange may follow. */
  restored: Set<Side>;
  counts: Map<string, number>;
};

export type Remembered = { token: string; items: Map<string, string> };

export function newWorld(
  world: Pick<World, 'nodes' | 'clock' | 'phone' | 'entry'>,
  random: Random,
  counts: Map<string, number>,
): World {
  return {
    ...world,
    ordered: random.chance(50),
    days: random.pick([0, 30]),
    at: {},
    seen: new Map(),
    lists: { home: [], facade: [] },
    known: new Map(),
    deleted: new Map(),
    since: new Map(),
    noticed: world.clock.now(),
    backups: { home: null, facade: null },
    restored: new Set(),
    counts,
  };
}

export function count({ counts }: World, what: string, by = 1): void {
  counts.set(what, (counts.get(what) ?? 0) + by);
}

export const sidesOf = ({ nodes }: World): Side[] =>
  nodes.facade === undefined ? ['home'] : ['home', 'facade'];

export const nodeAt = ({ nodes }: World, side: Side): TestNode => nodes[side]!;

export async function phoneAt(world: World, side: Side): Promise<At> {
  const node = nodeAt(world, side);
  return world.at[side] ??= {
    session: await login(node, world.phone),
    calendar: await open(node, world.phone, world.entry.path),
  };
}

/** An event that a test wants. `lost`: based on a version that no node has any more. */
type Wanted = { side: Side; name: string; uid: string | null; lost: boolean };

/**
 * The same event is written on both sides, or alone by a phone that comes from a node that is lost. Sometimes one of
 * them is under a second name as well, so that it is hidden there (7.3) above another event.
 */
export async function clash(random: Random, world: World): Promise<void> {
  const [name, second] = random.shuffled(NAMES);
  const sides = random.shuffled(sidesOf(world));
  const [one, other] = [sides[0], sides.at(-1)!];
  const lost = one === other;
  const isTangled = random.chance(40);
  const uid = random.pick(UIDS);
  const under = isTangled ? 'v' : uid;
  await edit(random, world, { side: one, name, uid: under, lost: false });
  const over = isTangled ? 'u' : uid;
  await edit(random, world, { side: other, name, uid: over, lost });
  if (isTangled) {
    await edit(random, world, { side: one, name: second, uid: over, lost });
  }
  for (let i = random.below(4); i > 0; i--) await cross(random, world);
}

/** A node loses the time in which a conflict was deleted, before or after the other one learned of it. */
export async function mishap(
  random: Random,
  world: World,
  clear: () => Promise<void>,
): Promise<void> {
  const side = random.pick(sidesOf(world));
  await clash(random, world);
  if (world.nodes.facade !== undefined) await fullExchange(random, world);
  await backUp(world, side);
  await clear();
  for (let i = random.below(4); i > 0; i--) await cross(random, world);
  if (random.chance(50)) await edit(random, world);
  await restore(world, side);
}

/**
 * One edit of an app, at any place or at the given one, and then it writes an event there. An ETag of a deleted conflict
 * must be known as an older one.
 */
export async function edit(
  random: Random,
  world: World,
  wanted?: Wanted,
): Promise<void> {
  world.clock.tick(random.below(3));
  const side = wanted?.side ?? random.pick(sidesOf(world));
  const { calendar, session } = await phoneAt(world, side);
  if (wanted === undefined && random.chance(6)) {
    await calendar.setProps({ color: `#00000${random.below(10)}` });
    return;
  }
  const { path } = world.entry;
  const name = wanted?.name ?? random.pick(NAMES);
  const other = random.pick(NAMES);
  const etag = await etagFor(random, world, name, wanted?.lost ?? null);
  const match = etag === null ? undefined : [etag];
  const isOld = etag !== null &&
    await nodeAt(world, side).read((db) => isCleared(db, parseEtag(etag)!.rev));
  const dice = wanted === undefined ? random.below(100) : 100;
  let at = name;
  let result;
  if (dice < 20) {
    result = await calendar.remove(name, { match });
  } else if (dice < 35) {
    at = other;
    const [from, to] = [{ path, name }, { path, name: other }];
    result = await session.move(from, to, { match }, random.chance(50));
  } else {
    const uid = wanted === undefined ? random.pick(UIDS) : wanted.uid;
    const item = event(uid, String(random.below(1000)));
    result = await calendar.put(name, item, { match });
  }
  if (isOld) {
    assertEquals(result.kind, 'precondition-failed');
    count(world, 'edits based on a deleted conflict');
  }
  if (result.kind === 'ok' && result.etag !== null) {
    world.seen.set(at, [...world.seen.get(at) ?? [], result.etag]);
  }
}

/** One that a phone has seen, or nothing. Sometimes one of an edit that no node has any more. */
async function etagFor(
  random: Random,
  { nodes, seen }: World,
  name: string,
  lost: boolean | null,
): Promise<string | null> {
  const known = seen.get(name) ?? [];
  const etag = known.length > 0 && random.chance(60)
    ? random.pick(known)
    : null;
  // Alone, only such an edit can make a conflict.
  const isLost = lost ??
    (nodes.facade === undefined && etag !== null && random.chance(50));
  if (!isLost) return etag;
  const older = [];
  if (etag !== null) {
    const { rev, replaces } = parseEtag(etag)!;
    older.push(await markOf(rev), ...replaces);
  }
  return formatEtag({
    rev: `${newId()}.7`,
    replaces: older.slice(0, 100),
  });
}

/** Somebody who took over a node writes a version that says that it replaces other events, and that loses. */
export async function forgeOver(random: Random, world: World): Promise<void> {
  const side = sidesOf(world).at(-1)!;
  const { visible } = await choiceAt(world, side);
  const items = [...visible.values()].filter(({ kind }) => kind === 'item');
  const [name] = random.shuffled(NAMES);
  const own = await nameObject((await keysOf(world)).index, name);
  const others = items.filter(({ object }) => object !== own);
  if (others.length === 0) return;
  const marks = others.flatMap(({ mark, replaces }) => [mark, ...replaces]);
  const item = event(random.pick(UIDS), 'forged');
  const replaces = [...new Set(marks)].slice(0, 100);
  await forge(nodeAt(world, side), world.entry, name, item, replaces);
  count(world, 'forged versions');
}

const keysOf = ({ entry }: World) => collectionKeys(entry);

/**
 * A clean-up takes nothing from the history before its 180 days are over (7.4, row 3): both nodes have had it, and
 * something newer, for so long. The newer one can be deleted by now. A deletion can go by itself (row 4).
 */
export async function cleaning(
  world: World,
  side: Side,
  work: () => Promise<unknown>,
): Promise<void> {
  const { id } = world.entry;
  await notice(world);
  const held = () => nodeAt(world, side).read((db) => heldIn(db, id));
  const before = await held();
  await work();
  const left = new Set((await held()).map(({ rev }) => rev));
  const cleared = new Set(await revsAt(world, side));
  const limit = world.clock.now() - KEEP_MS;
  const isOld = ({ met }: Known) => met !== null && met <= limit;
  const all = [...world.known.values()];
  for (const { rev, mark, kind } of before) {
    if (left.has(rev) || cleared.has(rev)) continue;
    const newer = all.filter(({ replaces }) => replaces.includes(mark));
    const isDue = isOld(world.known.get(rev)!) &&
      (kind === 'deleted' || newer.some(isOld));
    assert(isDue, 'it left the history too early');
    count(world, 'versions that left the history');
  }
}

/** What the nodes hold now. Everything that has gone since the last time is `expired` or `lost`. */
export async function notice(
  world: World,
  gone: Known['gone'] = 'expired',
): Promise<void> {
  const { id } = world.entry;
  const held = new Map<Position, number>();
  const named = new Set<Mark>();
  for (const side of sidesOf(world)) {
    await nodeAt(world, side).read((db) => {
      for (const one of heldIn(db, id)) {
        held.set(one.rev, 1 + (held.get(one.rev) ?? 0));
        for (const mark of one.replaces) named.add(mark);
        if (world.known.has(one.rev)) continue;
        const revision = loadRevision(db, one.rev)!;
        world.known.set(one.rev, {
          ...one,
          revision,
          met: null,
          gone: null,
        });
      }
      for (const mark of clearedIn(db, id)) named.add(mark);
    });
  }
  for (const one of world.known.values()) {
    const isThere = held.has(one.rev) || named.has(one.mark);
    one.gone = isThere ? null : one.gone ?? gone;
    if (isThere) one.isForgotten = false;
    // It got there at some moment since the last look.
    if (held.get(one.rev) === sidesOf(world).length) one.met ??= world.noticed;
  }
  const lost = await lostAt(world, 'home');
  for (const rev of world.since.keys()) {
    if (!lost.has(rev)) world.since.delete(rev);
  }
  for (const rev of lost) {
    // It began at some moment since the last look.
    if (!world.since.has(rev)) world.since.set(rev, world.noticed);
  }
  world.noticed = world.clock.now();
}

/** Every conflict by the pure rules, also hidden ones. */
export async function lostAt(
  world: World,
  side: Side,
): Promise<Set<Position>> {
  const { hidden, conflicts } = await choiceAt(world, side);
  return new Set([...hidden, ...conflicts].map(({ rev }) => rev));
}

export function choiceAt(world: World, side: Side) {
  const { id } = world.entry;
  return nodeAt(world, side).read((db) =>
    choose(heldIn(db, id), clearedIn(db, id))
  );
}

export function marksAt(world: World, side: Side): Promise<ClearedMark[]> {
  return nodeAt(world, side).read((db) =>
    [...allCleared(db)].filter(({ collection }) =>
      collection === world.entry.id
    )
  );
}

export type Page = { revisions: Revision[] } | { marks: ClearedMark[] };

/** What the link does with a page: all of it in one transaction, in this order. Returns the false marks. */
export async function take(
  world: World,
  side: Side,
  ...page: Page[]
): Promise<ClearedMark[]> {
  const { store } = nodeAt(world, side);
  const restored = world.restored.has(side);
  return await store.write(async (db) => {
    const parts: (Arrival[] | { marks: PreparedCleared[] })[] = [];
    for (const part of page) {
      parts.push(
        'marks' in part
          ? { marks: await prepareCleared(part.marks) }
          : await prepareImport(store, db, part.revisions),
      );
    }
    const now = store.clock();
    return store.commit(() =>
      parts.flatMap((part) => {
        if (!('marks' in part)) applyImport(store, db, part, now);
        else if (side === 'facade') applyCleared(store, db, part.marks, now);
        else return takeCleared(store, db, part.marks, { restored, now });
        return [];
      })
    );
  });
}

/** The peer has these, and everything in the log up to `until`, and says so. */
async function confirm(
  world: World,
  side: Side,
  revs: readonly Position[],
  until = 0,
): Promise<void> {
  const { store } = nodeAt(world, side);
  const list = JSON.stringify(revs);
  const these = `(rev IN (SELECT value FROM json_each(?1))
    OR rev IN (SELECT rev FROM log WHERE seq <= ?2))`;
  await store.write((db) =>
    Promise.resolve(store.commit(() => {
      run(
        db,
        `UPDATE revisions SET shared = ?3 WHERE shared IS NULL AND ${these}`,
        list,
        until,
        store.clock(),
      );
      run(db, `DELETE FROM log WHERE seq <= ?2 OR ${these}`, list, until);
    }))
  );
}

/** Something crosses the link. After a restore that is a full exchange. */
export async function cross(random: Random, world: World): Promise<void> {
  if (world.nodes.facade === undefined) return;
  if (world.restored.size > 0) return await fullExchange(random, world);
  const side = random.pick(sidesOf(world));
  // Also when nothing asks for it.
  if (random.chance(10)) await fullExchange(random, world);
  else if (world.ordered) await sendLog(random, world, side);
  else await sendSome(random, world, side);
}

const otherSide = (side: Side): Side => side === 'home' ? 'facade' : 'home';

type LogRow = { seq: number; rev: Position | null; data: string | null };

/** The first entries of the log, in their order. The confirmation can get lost: then they come again. */
async function sendLog(
  random: Random,
  world: World,
  side: Side,
): Promise<void> {
  const { id } = world.entry;
  const all = await nodeAt(world, side).read((db) =>
    rows<LogRow>(
      db,
      `SELECT log.seq, log.rev, log.data FROM log
       LEFT JOIN revisions r ON r.rev = log.rev
       WHERE r.collection = ?1
         OR log.type = 'cleared' AND json_extract(data, '$.collection') = ?1
       ORDER BY log.seq`,
      id,
    ).map((entry) => ({
      ...entry,
      revision: entry.rev === null ? null : loadRevision(db, entry.rev)!,
    }))
  );
  if (all.length === 0) return;
  const page = all.slice(0, 1 + random.below(all.length));
  await arrive(
    world,
    otherSide(side),
    ...page.map(({ revision, data }) =>
      revision !== null
        ? { revisions: [revision] }
        : { marks: [JSON.parse(data!)] }
    ),
  );
  if (random.chance(20)) return;
  const revs = page.flatMap(({ rev }) => rev ?? []);
  await confirm(world, side, revs, page.at(-1)!.seq);
}

/**
 * Some of these. A hidden version is deleted only after every other one with its name (7.5), so its mark comes after
 * theirs in the log. Without them one of the others would be shown.
 */
export function withEarlier(
  { deleted }: Pick<World, 'deleted'>,
  marks: readonly ClearedMark[],
  isChosen: () => boolean,
): ClearedMark[] {
  const chosen = new Set(marks.filter(isChosen).map(({ rev }) => rev));
  for (const rev of chosen) { // also those that are added meanwhile
    for (const other of deleted.get(rev)?.others ?? []) chosen.add(other);
  }
  return marks.filter(({ rev }) => chosen.has(rev));
}

/** Any of what one side holds, in any order, some of it twice. */
async function sendSome(
  random: Random,
  world: World,
  side: Side,
): Promise<void> {
  const own = await nodeAt(world, side).held(world.entry.id);
  const some = random.shuffled(own.filter(() => random.chance(60)));
  const marks = side === 'home' && random.chance(50)
    ? withEarlier(world, await marksAt(world, 'home'), () => random.chance(60))
    : [];
  const early = random.chance(50);
  const to = otherSide(side);
  const send = async () => {
    if (marks.length > 0) await arrive(world, to, { marks });
  };
  if (early) await send();
  const order = [...some, ...some.slice(0, 2)];
  while (order.length > 0) {
    await arrive(world, to, {
      revisions: order.splice(0, 1 + random.below(5)),
    });
  }
  if (!early) await send();
  if (random.chance(70)) await confirm(world, side, some.map(({ rev }) => rev));
}

/** A page arrives. Phones there can go on from what they have. */
async function arrive(
  world: World,
  side: Side,
  ...page: Page[]
): Promise<void> {
  const { calendar } = await phoneAt(world, side);
  const before = await rememberList(calendar);
  await take(world, side, ...page);
  await requireChanges(world, calendar, before);
  if (!world.ordered) return;
  for (const part of page) {
    if (!('marks' in part)) continue;
    for (const { rev } of part.marks) await requireWinner(world, rev);
  }
}

const headOf = (node: TestNode): Promise<number> =>
  node.read((db) => rows<{ seq: number }>(db, 'SELECT seq FROM node')[0].seq);

/**
 * Section 8.5, also with phones that go on meanwhile and with a Facade that sends false marks. `calm`: without both, so
 * that the nodes have the same afterwards.
 */
export async function fullExchange(
  random: Random,
  world: World,
  calm = false,
): Promise<void> {
  const [home, facade] = [nodeAt(world, 'home'), nodeAt(world, 'facade')];
  const { id } = world.entry;
  const above = await facade.held(id);
  const aboveUntil = await headOf(facade);
  const theirs = await marksInPages(world, 'facade', 1 + random.below(3));
  if (!calm && random.chance(20)) await edit(random, world);
  // Nobody can tell after a rollback of Home.
  const isFalse = !calm && !world.restored.has('home') && random.chance(50);
  const wrong = isFalse ? await falseMarks(world, theirs) : [];
  const revisions = random.shuffled(above);
  const marks = [...theirs, ...wrong];
  const page = random.shuffled<Page>([{ revisions }, { marks }]);
  const before = await marksAt(world, 'home');
  const told = await take(world, 'home', ...page);
  assertEquals(told, wrong.slice(0, 1));
  if (!world.restored.has('home')) {
    assertEquals(await revsAt(world, 'home'), before.map(({ rev }) => rev));
    count(world, 'false marks', wrong.length);
  }
  await confirm(world, 'facade', above.map(({ rev }) => rev), aboveUntil);
  const below = await home.held(id);
  const own = await marksInPages(world, 'home', 1 + random.below(3));
  const belowUntil = await headOf(home);
  if (!calm && random.chance(20)) await edit(random, world);
  await take(
    world,
    'facade',
    ...random.shuffled<Page>([{ revisions: random.shuffled(below) }, {
      marks: own,
    }]),
  );
  await confirm(world, 'home', below.map(({ rev }) => rev), belowUntil);
  world.restored.clear();
}

const revsAt = async (world: World, side: Side): Promise<Position[]> =>
  (await marksAt(world, side)).map(({ rev }) => rev);

/** First one that Home has never made, then true ones that name too much: all that apps see now. */
async function falseMarks(
  world: World,
  theirs: readonly ClearedMark[],
): Promise<ClearedMark[]> {
  const { visible } = await choiceAt(world, 'home');
  const replaces = [...visible.values()].map(({ mark }) => mark);
  return [
    { collection: world.entry.id, rev: `${newId()}.9`, replaces },
    ...theirs.map((mark) => ({ ...mark, replaces })),
  ];
}

/** As the link reads them: a few at a time, each page from the last one before. */
async function marksInPages(
  world: World,
  side: Side,
  size: number,
): Promise<ClearedMark[]> {
  const all: ClearedMark[] = [];
  while (true) {
    const page = await nodeAt(world, side).read((
      db,
    ) => [...allCleared(db, all.at(-1)?.rev).take(size)]);
    all.push(...page);
    if (page.length < size) break;
  }
  return all.filter(({ collection }) => collection === world.entry.id);
}

/** A version that no clean-up has removed arrives once more, from wherever. */
export async function repeat(random: Random, world: World): Promise<void> {
  const there = [...world.known.values()].filter(({ gone }) => gone === null);
  if (there.length === 0) return;
  const some = Array.from(
    { length: 1 + random.below(4) },
    () => random.pick(there).revision,
  );
  await take(world, random.pick(sidesOf(world)), { revisions: some });
  // For the node that gets it, the other one has it.
  for (const { rev } of some) world.known.get(rev)!.met ??= world.clock.now();
}

const expiredIn = ({ known }: World): Set<Position> =>
  new Set(
    [...known.values()].filter(({ gone }) => gone === 'expired')
      .map(({ rev }) => rev),
  );

/** Home was put back to when only these had expired. */
function forget(
  known: Iterable<Known>,
  expired: ReadonlySet<Position>,
): void {
  for (const one of known) {
    if (one.gone === 'expired' && !expired.has(one.rev)) one.isForgotten = true;
  }
}

export async function backUp(world: World, side: Side): Promise<void> {
  await notice(world);
  const file = await nodeAt(world, side).backUp();
  world.backups[side] = {
    file,
    since: new Map(world.since),
    expired: expiredIn(world),
  };
}

export async function restore(world: World, side: Side): Promise<void> {
  const backup = world.backups[side];
  if (backup === null) return;
  await notice(world); // what both had until now
  const node = nodeAt(world, side);
  await node.restore(backup.file);
  node.store.setCatchUp(asking(() => Promise.resolve(true)));
  delete world.at[side];
  world.lists[side] = [];
  if (side === 'home') world.since = new Map(backup.since);
  if (world.nodes.facade !== undefined) world.restored.add(side);
  await notice(world, 'lost');
  if (side === 'home') forget(world.known.values(), backup.expired);
  // If nobody knows of a deletion any more, the version is an ordinary conflict again.
  const marks = await Promise.all(
    sidesOf(world).map((one) => marksAt(world, one)),
  );
  const still = new Set(marks.flat().map(({ rev }) => rev));
  for (const rev of world.deleted.keys()) {
    if (!still.has(rev)) world.deleted.delete(rev);
  }
  count(world, `restores of ${side}`);
}

/** Runs what can delete conflicts at Home, and notes which ones, what had won, and that they were old enough. */
export async function deleting(
  world: World,
  days: number,
  work: () => Promise<void>,
): Promise<Position[]> {
  const { id } = world.entry;
  await notice(world);
  const { shown, visible } = await choiceAt(world, 'home');
  const held = await nodeAt(world, 'home').read((db) => heldIn(db, id));
  const before = new Set(await revsAt(world, 'home'));
  const waiting = await nodeAt(world, 'home').read((db) =>
    new Set(
      rows<{ rev: Position }>(
        db,
        `SELECT rev FROM revisions WHERE shared IS NULL
         UNION SELECT rev FROM log WHERE rev IS NOT NULL`,
      ).map(({ rev }) => rev),
    )
  );
  await work();
  const after = await revsAt(world, 'home');
  const gone = after.filter((rev) => !before.has(rev));
  const byUid = new Map(
    [...visible.values()].map((one) => [one.uidTag ?? one.rev, one.rev]),
  );
  for (const rev of gone) {
    const one = world.known.get(rev)!;
    const since = world.since.get(rev);
    assert(since !== undefined, 'it was no conflict');
    assert(!waiting.has(rev), 'the public server does not have it yet');
    assert(since <= world.clock.now() - days * DAY, 'it was deleted too early');
    const winner = shown.get(one.object)?.rev;
    const instead = winner === rev ? byUid.get(one.uidTag ?? rev) : winner;
    const others = held.filter(({ object }) => object === one.object);
    const noted = world.deleted.get(rev) ??
      { winners: new Set(), others: new Set() };
    noted.winners.add(instead!);
    for (const other of others) noted.others.add(other.rev);
    world.deleted.set(rev, noted);
  }
  count(world, 'conflicts deleted', gone.length);
  return gone;
}

/** What the timer of Home does, without the rest of the clean-up. */
export async function clearOld(
  { nodes: { home }, clock }: World,
  days: number,
): Promise<void> {
  const { store } = home;
  // Everything that began to lose until then, this very moment included.
  const limit = clock.now() - days * DAY + 1;
  await store.write((db) =>
    Promise.resolve(
      store.commit(() => {
        clearConflictsBefore(store, db, limit);
      }, { urgent: true }),
    )
  );
}

export async function rememberList(calendar: Collection): Promise<Remembered> {
  const { token, items } = await listOf(calendar);
  return {
    token,
    items: new Map(items.map(({ name, etag }) => [name, etag])),
  };
}

/** A phone that applies the changes to its old list has the present one, or it is told to read everything. */
export async function requireChanges(
  world: World,
  calendar: Collection,
  { token, items }: Remembered,
): Promise<void> {
  const changes = await calendar.changes(token);
  if (changes.kind !== 'ok') {
    assertEquals(changes.kind, 'invalid-token');
    count(world, 'lists read in full');
    return;
  }
  const mine = new Map(items);
  for (const { name, etag } of changes.changed) mine.set(name, etag);
  for (const name of changes.removed) mine.delete(name);
  const now = await rememberList(calendar);
  assertEquals([...mine].sort(), [...now.items].sort());
  assertEquals(changes.token, now.token);
}
