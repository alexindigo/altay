// Random histories in which Home deletes conflicts for good, on one node and on two. The checks are check 8 of the
// protocol model: section 7.5 of the Home-Facade API.
import { assert, assertEquals } from '@std/assert';
import { clean, KEEP_MS } from '#altay/store/clean.ts';
import { rows } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import {
  addToHome,
  asking,
  DAY,
  giveDevice,
  listOf,
  newEntry,
  newPhone,
  pair,
  type Phone,
  requireConsistent,
  TestNode,
  withCollections,
} from './setup.ts';
import { type Random, runHistories } from './random.ts';
import {
  backUp,
  choiceAt,
  clash,
  cleaning,
  clearOld,
  count,
  cross,
  deleting,
  edit,
  forgeOver,
  fullExchange,
  lostAt,
  marksAt,
  mishap,
  newWorld,
  nodeAt,
  notice,
  phoneAt,
  rememberList,
  repeat,
  requireChanges,
  restore,
  sidesOf,
  type World,
} from './clearing-world.ts';
import { requireSameWithThem } from './clearing-truth.ts';

/** Everything apps can get from Home, also with every token that a phone still has. */
async function seenAtHome(world: World) {
  const { calendar } = await phoneAt(world, 'home');
  const { items, token } = await listOf(calendar);
  const answers = [];
  for (const list of world.lists.home) {
    answers.push(await calendar.changes(list.token));
  }
  // The color is only in the properties, which `visible` has too.
  const { visible } = await choiceAt(world, 'home');
  return { shown: { items, token, visible: [...visible].sort() }, answers };
}

/** Home deletes what is old enough. Apps must not notice, and nothing new may become a conflict. */
async function clear(world: World, days: number): Promise<void> {
  const before = await seenAtHome(world);
  const lost = await lostAt(world, 'home');
  const gone = await deleting(world, days, () => clearOld(world, days));
  const after = await seenAtHome(world);
  assertEquals(after.shown, before.shown);
  for (const [i, old] of before.answers.entries()) {
    const now = after.answers[i];
    if (old.kind === 'ok' && now.kind === 'invalid-token') {
      // A phone away since before the version was hidden or lost its name lists everything once.
      assert(old.changed.length + old.removed.length > 0, 'a good token');
      count(world, 'tokens older than a deleted name');
    } else assertEquals(now, old);
  }
  const left = await lostAt(world, 'home');
  for (const rev of left) assert(lost.has(rev), 'a new conflict');
  for (const rev of gone) assert(!left.has(rev), 'it is still a conflict');
  await requireAllowed(world, days);
}

/** Of those that are old enough, only the ones are left that have to wait. */
async function requireAllowed(world: World, days: number): Promise<void> {
  const { id } = world.entry;
  const { shown, conflicts } = await choiceAt(world, 'home');
  const limit = world.clock.now() - days * DAY;
  type Old = { rev: string; object: string; known: 0 | 1 };
  const old = await nodeAt(world, 'home').read((db) =>
    rows<Old>(
      db,
      `SELECT r.rev, r.object, r.shared IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM log WHERE log.rev = r.rev) AS known
       FROM conflicts c JOIN revisions r ON r.rev = c.rev
       WHERE r.collection = ? AND c.since <= ?`,
      id,
      limit,
    )
  );
  for (const { rev, object, known } of old) {
    const isHidden = shown.get(object)?.rev === rev;
    const others = conflicts.some((one) => one.object === object);
    assert(known === 0 || isHidden && others, 'it could have been deleted');
    count(world, known === 0 ? 'not at the public server yet' : 'other name');
  }
}

async function step(random: Random, world: World): Promise<void> {
  const dice = random.below(100);
  if (dice < 34) await edit(random, world);
  else if (dice < 38) await forgeOver(random, world);
  else if (dice < 50) await clash(random, world);
  else if (dice < 68) await cross(random, world);
  else if (dice < 80) await clear(world, world.days);
  else if (dice < 85) await repeat(random, world);
  else if (dice < 87) await backUp(world, random.pick(sidesOf(world)));
  else if (dice < 89) await restore(world, random.pick(sidesOf(world)));
  else if (dice < 91) await mishap(random, world, () => clear(world, 0));
  else if (dice < 95) {
    world.clock.tick(random.below(45) * DAY);
  } else {
    const side = random.pick(sidesOf(world));
    const { calendar } = await phoneAt(world, side);
    world.lists[side].push(await rememberList(calendar));
  }
  await notice(world);
}

/** Both nodes have the same, and nothing of what was deleted. */
async function requireSettled(world: World): Promise<void> {
  const [home, ...others] = sidesOf(world);
  const at = async (side: typeof home) => ({
    list: await rememberList((await phoneAt(world, side)).calendar)
      .then(({ items }) => [...items].sort()),
    lost: [...await lostAt(world, side)].sort(),
    marks: (await marksAt(world, side)).map(({ rev }) => rev),
  });
  const here = await at(home);
  for (const side of others) assertEquals(await at(side), here);
  for (const side of sidesOf(world)) {
    await requireConsistent(nodeAt(world, side), world.entry.id);
  }
  assertEquals(new Set(here.marks), new Set(world.deleted.keys()));
}

/**
 * After the clean-up not even the text is left, nor anything that they had replaced long ago. Before it there can be a
 * version that the peer has confirmed since.
 */
async function requireNothingLeft(world: World): Promise<void> {
  const { id } = world.entry;
  const marks = (await marksAt(world, 'home')).map(({ rev }) => rev);
  for (const side of sidesOf(world)) {
    await nodeAt(world, side).read((db) => {
      const left = rows(
        db,
        `SELECT rev FROM revisions
         WHERE rev IN (SELECT value FROM json_each(?))`,
        JSON.stringify(marks),
      );
      assertEquals(left, []);
      const old = rows(
        db,
        `SELECT 1 FROM revisions r
         JOIN cleared_marks m ON m.collection = r.collection AND m.mark = r.mark
         WHERE r.collection = ?1 AND r.place = 'held' AND r.kind <> 'props'
           AND r.shared <= ?2 AND m.since <= ?2`,
        id,
        world.clock.now() - KEEP_MS,
      );
      assertEquals(old, [], 'the history of deleted conflicts');
    });
  }
}

/** Phones go on during the first exchange, and then they stop. */
async function settle(random: Random, world: World): Promise<void> {
  if (world.nodes.facade !== undefined) await fullExchange(random, world);
  await exchangeAlone(random, world);
}

/** Without edits meanwhile. */
async function exchangeAlone(random: Random, world: World): Promise<void> {
  if (world.nodes.facade !== undefined) await fullExchange(random, world, true);
  await notice(world);
}

async function history(random: Random, world: World): Promise<void> {
  for (const side of sidesOf(world)) {
    const { calendar } = await phoneAt(world, side);
    world.lists[side].push(await rememberList(calendar));
  }
  await notice(world);
  const rounds = 1 + random.below(2);
  for (let round = 0; round < rounds; round++) {
    const steps = 6 + random.below(25);
    for (let i = 0; i < steps; i++) await step(random, world);
    await settle(random, world);
    await requireSettled(world);
    for (const side of sidesOf(world)) {
      await requireSameWithThem(world, side);
      const { calendar } = await phoneAt(world, side);
      for (const list of world.lists[side]) {
        await requireChanges(world, calendar, list);
      }
    }
    await cleanUp(random, world);
  }
  // Everything is shared now, so nothing has to wait.
  await clear(world, 0);
  await settle(random, world);
  await clear(world, 0);
  assertEquals(await lostAt(world, 'home'), new Set());
  await cleanUp(random, world);
}

/** The clean-up of both nodes, also after a long time, changes nothing that apps see. */
async function cleanUp(random: Random, world: World): Promise<void> {
  await exchangeAlone(random, world);
  const shown = async () =>
    [...(await choiceAt(world, 'home')).visible.values()]
      .map(({ rev }) => rev).sort();
  const before = await shown();
  if (random.chance(30)) world.clock.tick(random.below(200) * DAY);
  for (const side of sidesOf(world)) {
    const { store } = nodeAt(world, side);
    const work = () => clean(store);
    if (side === 'facade') await cleaning(world, side, work);
    else {
      await cleaning(world, side, async () => {
        await deleting(world, 0, work);
      });
    }
  }
  await exchangeAlone(random, world);
  assertEquals(await shown(), before);
  await requireSettled(world);
  for (const side of sidesOf(world)) {
    await clean(nodeAt(world, side).store);
  }
  await requireNothingLeft(world);
}

type Nodes = World['nodes'] & Pick<World, 'clock' | 'phone'> & AsyncDisposable;

async function alone(): Promise<Nodes> {
  const home = new TestNode();
  const entry = newEntry('first');
  const phone = await newPhone([entry]);
  await addToHome(home, [entry], [phone]);
  return {
    home,
    clock: home.clock,
    phone,
    [Symbol.asyncDispose]: () => home[Symbol.asyncDispose](),
  };
}

/** Every lane has its own stores, and new ones after a while. Every history has a calendar of its own. */
async function runWorlds(
  name: string,
  usual: number,
  make: () => Promise<Nodes>,
): Promise<Map<string, number>> {
  const lanes = new Map<number, { nodes: Nodes; phone: Phone; used: number }>();
  const counts = new Map<string, number>();
  try {
    await runHistories(name, usual, async (random, index, lane) => {
      let own = lanes.get(lane);
      if (own === undefined || own.used === 100) {
        await own?.nodes[Symbol.asyncDispose]();
        const nodes = await make();
        for (const { store } of [nodes.home, nodes.facade ?? nodes.home]) {
          store.setCatchUp(asking(() => Promise.resolve(true)));
        }
        lanes.set(lane, own = { nodes, phone: nodes.phone, used: 0 });
      }
      own.used++;
      const { home, facade, clock } = own.nodes;
      const entry = newEntry(`h-${index}`);
      const phone = own.phone = await withCollections(own.phone, [entry]);
      await addToHome(home, [entry], [phone]);
      if (facade !== undefined) {
        await giveDevice(facade, phone);
        await importRevisions(facade.store, await home.held(entry.id));
        await home.confirm();
      }
      const nodes = facade === undefined ? { home } : { home, facade };
      const parts = { nodes, clock, phone, entry };
      await history(random, newWorld(parts, random, counts));
    }, 4);
  } finally {
    for (const { nodes } of lanes.values()) await nodes[Symbol.asyncDispose]();
  }
  for (const [what, many] of [...counts].sort()) console.log(many, what);
  return counts;
}

Deno.test('Home alone deletes conflicts, and apps notice nothing', async () => {
  const counts = await runWorlds('cleared, one node', 40, alone);
  assert(counts.get('conflicts deleted')! > 0);
});

Deno.test('two nodes delete the same conflicts, and nothing comes back', async () => {
  const counts = await runWorlds('cleared, two nodes', 40, pair);
  assert(counts.get('conflicts deleted')! > 0);
});
