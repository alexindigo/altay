// The same random history in two worlds, one with refused edits and one without. Apps must not be able to tell them
// apart: rule 1 of addendum 4 to wave 2.
import { assert, assertEquals } from '@std/assert';
import { isSameContent } from '#altay/content/same.ts';
import type { Collection, Session } from '#altay/contract/vault.ts';
import type { Mark, Position } from '#altay/contract/ids.ts';
import { parseEtag } from '#altay/crypto/etag.ts';
import { collectionKeys } from '#altay/crypto/keys.ts';
import { openRevision } from '#altay/crypto/revision.ts';
import { clean } from '#altay/store/clean.ts';
import { rows } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import { importRefused } from '#altay/store/refuse.ts';
import {
  listRefused,
  loadRefused,
  unconfirmedRefused,
} from '#altay/store/refused.ts';
import { loadRevision } from '#altay/store/revisions.ts';
import { parseToken } from '#altay/store/token.ts';
import {
  asking,
  conflictsIn,
  DAY,
  event,
  listOf,
  login,
  type Pair,
  pair,
  requireConsistent,
  type TestNode,
} from './setup.ts';
import { Random, runHistories } from './random.ts';

const NAMES = ['a', 'b', 'c'];
const UIDS = ['u', 'v', null];
const TEXTS = 6;
const SIDES = ['home', 'facade'] as const;
type Side = typeof SIDES[number];

type World = {
  both: Pair;
  at: Record<Side, { calendar: Collection; session: Session }>;
  /** Every ETag that apps have seen, by name. */
  seen: Map<string, string[]>;
  /** What an app was told, step by step. */
  answers: string[];
};

async function newWorld(): Promise<World> {
  const both = await pair();
  for (const node of [both.home, both.facade]) {
    node.store.setCatchUp(asking(() => Promise.resolve(true)));
  }
  const phoneAt = async (node: TestNode, open: () => Promise<Collection>) => ({
    calendar: await open(),
    session: await login(node, both.phone),
  });
  return {
    both,
    at: {
      home: await phoneAt(both.home, both.atHome),
      facade: await phoneAt(both.facade, both.atFacade),
    },
    seen: new Map(),
    answers: [],
  };
}

/** One step of an app or of the link. It takes the same decisions in both worlds. */
async function step(random: Random, world: World): Promise<void> {
  const { both, seen, answers } = world;
  // Never the same moment twice: with equal times the position decides, and positions differ.
  both.clock.tick(1 + random.below(3));
  const side = random.pick(SIDES);
  const { calendar, session } = world.at[side];
  const name = random.pick(NAMES);
  const known = seen.get(name) ?? [];
  const match = known.length > 0 && random.chance(60)
    ? [random.pick(known)]
    : undefined;
  const text = String(random.below(TEXTS));
  const item = event(random.pick(UIDS), text);
  const dice = random.below(100);
  const note = (at: string, kind: string, etag?: string | null) => {
    answers.push(kind);
    if (etag) seen.set(at, [...seen.get(at) ?? [], etag]);
  };
  if (dice < 20) {
    await cross(random, world, side);
  } else if (dice < 35) {
    note(name, (await calendar.remove(name, { match })).kind);
  } else if (dice < 50) {
    const to = { path: 'work', name: random.pick(NAMES) };
    const from = { path: 'work', name };
    const moved = await session.move(from, to, { match }, true);
    note(to.name, moved.kind, moved.kind === 'ok' ? moved.etag : null);
  } else {
    const result = await calendar.put(name, item, { match });
    note(name, result.kind, result.kind === 'ok' ? result.etag : null);
  }
}

/** Some of what one side holds arrives at the other. */
async function cross(
  random: Random,
  { both }: World,
  side: Side,
): Promise<void> {
  const [from, to] = side === 'home'
    ? [both.home, both.facade]
    : [both.facade, both.home];
  const some = (await from.held()).filter(() => random.chance(60));
  await importRevisions(to.store, random.shuffled(some));
}

/** An app loses an edit. Only in one of the worlds, and with random numbers of its own. */
async function refuse(random: Random, { at, both }: World): Promise<number> {
  const { calendar } = at[random.pick(SIDES)];
  const text = String(random.below(TEXTS));
  const item = event(random.pick(UIDS), text);
  const { token } = await listOf(calendar);
  const kept = await calendar.keepRefused(random.pick(NAMES), item);
  assert(kept.kind !== 'failed');
  assertEquals((await listOf(calendar)).token, token);
  if (random.chance(30)) await deliverRefused(both);
  return kept.kind === 'kept' ? 1 : 0;
}

async function deliverRefused({ home, facade }: Pair): Promise<void> {
  const entries = await facade.read((db) =>
    [...unconfirmedRefused(db)].map(({ entry }) => entry)
  );
  await importRefused(home.store, entries);
}

/** Positions and marks have other values in each world. They get the number of their revision instead. */
type Names = { positions: Map<Position, string>; marks: Map<Mark, string> };

async function namesOf({ both }: World): Promise<Names> {
  const names: Names = { positions: new Map(), marks: new Map() };
  for (const node of [both.home, both.facade]) {
    const own = await node.read((db) =>
      rows<{ rev: Position; mark: Mark }>(
        db,
        `SELECT rev, mark FROM revisions r
         WHERE EXISTS (SELECT 1 FROM runs WHERE run = substr(r.rev, 1, 26))
         ORDER BY CAST(substr(rev, 28) AS INTEGER)`,
      )
    );
    own.forEach(({ rev, mark }, i) => {
      names.positions.set(rev, `${node.role} ${i}`);
      names.marks.set(mark, `${node.role} ${i}`);
    });
  }
  return names;
}

/** Everything apps can see, and what the web pages call a conflict. */
async function view(world: World, names: Names) {
  const { both, at, answers } = world;
  const nameOf = (rev: Position | null) =>
    rev === null ? null : names.positions.get(rev)!;
  const sides = [];
  for (const side of SIDES) {
    const { items, token } = await listOf(at[side].calendar);
    const { pos, home, facade } = parseToken(token)!;
    const conflicts = await conflictsIn(both[side], both.entry.id);
    sides.push({
      token: [pos, nameOf(home), nameOf(facade)],
      items: items.map(({ name, etag }) => {
        const { rev, replaces } = parseEtag(etag)!;
        const marks = replaces.map((mark) => names.marks.get(mark)!);
        return [name, nameOf(rev), marks];
      }).sort(),
      conflicts: conflicts.map(nameOf).sort(),
    });
  }
  return { answers, sides };
}

/** No refused edit at Home says the same as a version of that item, or as another one. */
async function requireNeeded({ both }: World): Promise<number> {
  const keys = await collectionKeys(both.entry);
  const texts = await both.home.store.read(async (db) => {
    const open = async (revision: Parameters<typeof openRevision>[1]) => {
      const plain = await openRevision(keys, revision);
      assert(plain.kind === 'item');
      const { object, uidTag, rev } = revision;
      return { object, uidTag, rev, body: plain.body };
    };
    const refused = [];
    for (const { rev } of listRefused(db)) {
      refused.push(await open(loadRefused(db, rev)!.revision));
    }
    const versions = [];
    const held = rows<{ rev: Position }>(
      db,
      "SELECT rev FROM revisions WHERE place = 'held' AND kind = 'item'",
    );
    for (const { rev } of held) {
      versions.push(await open(loadRevision(db, rev)!));
    }
    return { refused, versions };
  });
  for (const one of texts.refused) {
    for (const other of [...texts.versions, ...texts.refused]) {
      const isSameItem = one.object === other.object ||
        (one.uidTag !== null && one.uidTag === other.uidTag);
      if (one.rev === other.rev || !isSameItem) continue;
      assert(!isSameContent(one.body, other.body), 'kept without need');
    }
  }
  return texts.refused.length;
}

Deno.test('refused edits change nothing that apps can see', async () => {
  let [kept, left] = [0, 0];
  await runHistories('refused', 40, async (random, index) => {
    const seed = random.below(2 ** 32);
    const extra = new Random(seed + 1);
    const worlds = [await newWorld(), await newWorld()];
    const [without, having] = worlds;
    await using _one = without.both;
    await using _two = having.both;
    const steps = 6 + random.below(20);
    const same = worlds.map(() => new Random(seed));
    const compare = async () => {
      const [a, b] = [
        await view(without, await namesOf(without)),
        await view(having, await namesOf(having)),
      ];
      assertEquals(b, a, `history ${index}`);
    };
    for (let i = 0; i < steps; i++) {
      for (const [n, world] of worlds.entries()) await step(same[n], world);
      while (extra.chance(40)) {
        const one = await refuse(extra, having);
        kept += one;
      }
    }
    await compare();
    for (const { both } of worlds) {
      await importRevisions(both.home.store, await both.facade.held());
      await importRevisions(both.facade.store, await both.home.held());
    }
    await deliverRefused(having.both);
    await compare();
    const needed = await requireNeeded(having);
    left += needed;
    for (const { both } of worlds) {
      for (const node of [both.home, both.facade]) {
        await node.confirm();
        await requireConsistent(node);
      }
      both.clock.tick(200 * DAY);
      for (const node of [both.home, both.facade]) await clean(node.store);
    }
    await compare();
    const waiting = await having.both.facade.read((db) => listRefused(db));
    assertEquals(waiting, []);
  }, 4);
  console.log(`${kept} refused edits, ${left} left for a person`);
  assert(kept > left && left > 0);
});
