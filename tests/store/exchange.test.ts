// Two real stores with random edits on both sides, whose revisions cross in any order.
import { assertEquals } from '@std/assert';
import type { Collection, Listed, Session } from '#altay/contract/vault.ts';
import { changeSettings } from '#altay/store/admin/settings.ts';
import { clean } from '#altay/store/clean.ts';
import { importRevisions } from '#altay/store/import.ts';
import {
  addToHome,
  asking,
  conflictsIn,
  DAY,
  event,
  giveDevice,
  listOf,
  login,
  newEntry,
  open,
  type Pair,
  pair,
  type Phone,
  requireConsistent,
  shownIn,
  type TestNode,
  withCollections,
} from './setup.ts';
import { type Random, runHistories } from './random.ts';

const NAMES = ['a', 'b', 'c'];
const UIDS = ['u', 'v', null];

type Remembered = { token: string; items: Map<string, string> };

/** Every ETag the phones have seen, on either node. */
type Seen = Map<string, string[]>;

/** A phone at one of the nodes. */
type At = { calendar: Collection; session: Session };

async function step(
  random: Random,
  both: Pair,
  { calendar, session }: At,
  seen: Seen,
): Promise<void> {
  both.clock.tick(random.below(3));
  const { path } = calendar;
  const name = random.pick(NAMES);
  const known = seen.get(name) ?? [];
  const match = known.length > 0 && random.chance(60)
    ? [random.pick(known)]
    : undefined;
  const dice = random.below(100);
  if (dice < 20) {
    await calendar.remove(name, { match });
  } else if (dice < 40) {
    const to = { path, name: random.pick(NAMES) };
    const overwrite = random.chance(50);
    const moved = await session.move({ path, name }, to, { match }, overwrite);
    remember(seen, to.name, moved.kind === 'ok' ? moved.etag : null);
  } else {
    const item = event(random.pick(UIDS), String(random.below(1000)));
    const result = await calendar.put(name, item, { match });
    remember(seen, name, result.kind === 'ok' ? result.etag : null);
  }
}

function remember(seen: Seen, name: string, etag: string | null): void {
  if (etag !== null) seen.set(name, [...seen.get(name) ?? [], etag]);
}

/** Some of what one side holds arrives at the other, in any order, some of it twice. */
async function cross(
  random: Random,
  both: Pair,
  collection: string,
): Promise<void> {
  const [from, to] = random.chance(50)
    ? [both.home, both.facade]
    : [both.facade, both.home];
  const own = await from.held(collection);
  const some = own.filter(() => random.chance(60));
  const order = random.shuffled([...some, ...some.slice(0, 2)]);
  while (order.length > 0) {
    const page = order.splice(0, 1 + random.below(5));
    await importRevisions(to.store, page);
  }
}

async function rememberList(calendar: Collection): Promise<Remembered> {
  const { token, items } = await listOf(calendar);
  return { token, items: toMap(items) };
}

const toMap = (items: Listed[]) =>
  new Map(items.map(({ name, etag }) => [name, etag]));

/** A phone that applies the changes to its old list has the present list. */
async function requireChanges(
  calendar: Collection,
  { token, items }: Remembered,
): Promise<void> {
  const changes = await calendar.changes(token);
  if (changes.kind !== 'ok') throw new Error(`no changes: ${changes.kind}`);
  for (const { name, etag } of changes.changed) items.set(name, etag);
  for (const name of changes.removed) items.delete(name);
  const { token: next, items: now } = await listOf(calendar);
  assertEquals([...items].sort(), [...toMap(now)].sort());
  assertEquals(changes.token, next);
}

async function describe(both: Pair, at: Record<Side, At>, id: string) {
  const sides = [];
  for (const side of SIDES) {
    sides.push({
      shown: await shownIn(at[side].calendar),
      conflicts: await conflictsIn(both[side], id),
    });
  }
  return sides;
}

const SIDES = ['home', 'facade'] as const;
type Side = typeof SIDES[number];

async function phoneAt(node: TestNode, phone: Phone, path: string) {
  const session = await login(node, phone);
  return { session, calendar: await open(node, phone, path) };
}

async function history(
  random: Random,
  both: Pair,
  phone: Phone,
  { path, id }: { path: string; id: string },
): Promise<void> {
  const seen: Seen = new Map();
  const at = {
    home: await phoneAt(both.home, phone, path),
    facade: await phoneAt(both.facade, phone, path),
  };
  const lists = {
    home: await rememberList(at.home.calendar),
    facade: await rememberList(at.facade.calendar),
  };
  const steps = 3 + random.below(10);
  const again = random.below(steps);
  for (let i = 0; i < steps; i++) {
    if (random.chance(25)) await cross(random, both, id);
    else await step(random, both, at[random.pick(SIDES)], seen);
    if (i !== again) continue;
    lists.home = await rememberList(at.home.calendar);
  }
  for (const side of SIDES) {
    await requireChanges(at[side].calendar, lists[side]);
  }
  await settle(random, both, id);
  const [home, facade] = await describe(both, at, id);
  assertEquals(home, facade);
  if (!random.chance(30)) return;
  // What the clean-up removes must not change what apps see.
  await both.home.confirm();
  await both.facade.confirm();
  both.clock.tick((30 + random.below(200)) * DAY);
  await clean(both[random.pick(SIDES)].store);
  assertEquals(await describe(both, at, id), [home, facade]);
  await settle(random, both, id);
  assertEquals(await describe(both, at, id), [home, facade]);
}

/** Until both have everything. */
async function settle(random: Random, both: Pair, id: string): Promise<void> {
  const [home, facade] = [await both.home.held(id), await both.facade.held(id)];
  await importRevisions(both.home.store, random.shuffled(facade));
  await importRevisions(both.facade.store, random.shuffled(home));
}

async function quickPair(): Promise<Pair> {
  const both = await pair();
  for (const node of [both.home, both.facade]) {
    node.store.setCatchUp(asking(() => Promise.resolve(true)));
  }
  // The ordinary clean-up only. Deleted conflicts have histories of their own.
  await changeSettings(both.home.store, { conflictDays: 100_000 });
  return both;
}

const LANES = 8;

Deno.test('two stores that exchange everything in any order show the same', async () => {
  // Every lane has its own two stores, and new ones after a while.
  const pairs = new Map<number, { both: Pair; phone: Phone; used: number }>();
  const end = async ({ both }: { both: Pair }) => {
    await requireConsistent(both.home);
    await requireConsistent(both.facade);
    await both[Symbol.asyncDispose]();
  };
  try {
    await runHistories('exchange', 300, async (random, index, lane) => {
      let own = pairs.get(lane);
      if (own === undefined || own.used === 100) {
        if (own !== undefined) await end(own);
        const both = await quickPair();
        pairs.set(lane, own = { both, phone: both.phone, used: 0 });
      }
      own.used++;
      // A calendar of its own, and the phone has only this one.
      const { both } = own;
      const entry = newEntry(`h-${index}`);
      own.phone = await withCollections(own.phone, [entry]);
      await addToHome(both.home, [entry], [own.phone]);
      await giveDevice(both.facade, own.phone);
      await importRevisions(both.facade.store, await both.home.held(entry.id));
      await history(random, both, own.phone, entry);
    }, LANES);
    for (const own of pairs.values()) await end(own);
  } finally {
    for (const { both } of pairs.values()) await both[Symbol.asyncDispose]();
  }
});
