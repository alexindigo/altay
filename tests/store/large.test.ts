// A calendar with more items than are opened at once: every way to read it gives the same, in the same order.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Item } from '#altay/contract/vault.ts';
import { OpenError } from '#altay/crypto/errors.ts';
import { BOUNDS } from '#altay/store/ahead.ts';
import { rows } from '#altay/store/database.ts';
import { allOf, etagOf, event, listOf, type Single, single } from './setup.ts';

const COUNT = BOUNDS.count * 3 + 1;

type Large = Single & { stored: Map<string, Item> };

/** Items of very different sizes, so that they do not get ready in their order. */
async function large(): Promise<Large> {
  const one = await single();
  const calendar = await one.work();
  const stored = new Map<string, Item>();
  for (let at = 0; at < COUNT; at++) {
    const name = `${at}.ics`;
    const item = event(`u${at}`, 'x'.repeat(at % 3 === 0 ? 100_000 : at));
    const etag = etagOf(await calendar.put(name, item, {}));
    stored.set(name, { name, etag, uid: `u${at}`, ...item });
  }
  return { ...one, stored };
}

/** The names in the order of lists, which is that of the tags in the database. */
async function namesInOrder({ node, entry, stored }: Large): Promise<string[]> {
  const shown = await node.read((db) =>
    rows<{ rev: string }>(
      db,
      `SELECT shown AS rev FROM objects
       WHERE collection = ? AND visible = 1 AND uid_tag IS NOT NULL ORDER BY object`,
      entry.id,
    )
  );
  const byRev = new Map(
    [...stored.values()].map(({ name, etag }) =>
      [etag.slice(1).split('~')[0], name] as const
    ),
  );
  return shown.map(({ rev }) => byRev.get(rev)!);
}

Deno.test('lists, queries and downloads of many items keep their order', async () => {
  const world = await large();
  await using _ = world.node;
  const { stored } = world;
  const calendar = await world.work();
  const names = await namesInOrder(world);
  assertEquals(names.length, COUNT);
  const items = names.map((name) => stored.get(name)!);
  assertEquals(
    (await listOf(calendar)).items,
    items.map(({ name, etag }) => ({ name, etag })),
  );
  assertEquals(await allOf(calendar), items);
  const asked = [...stored.keys()].flatMap((name) => [name, `no ${name}`, '']);
  asked.push('3.ics');
  assertEquals(
    await calendar.get(asked),
    asked.map((name) => stored.get(name) ?? null),
  );
});

Deno.test('changes of many items come in the order in which they were made', async () => {
  const { node, work, stored } = await large();
  await using _ = node;
  const before = (await work()).token;
  const calendar = await work();
  const changed: { name: string; etag: string }[] = [];
  const removed: string[] = [];
  for (const name of [...stored.keys()].reverse()) {
    if (changed.length > removed.length) {
      etagOf(await calendar.remove(name, {}));
      removed.push(name);
    } else {
      const item = event(stored.get(name)!.uid, 'new');
      changed.push({ name, etag: etagOf(await calendar.put(name, item, {})) });
    }
  }
  assert(removed.length > BOUNDS.count);
  const { token } = await work();
  assertEquals(await calendar.changes(before), {
    kind: 'ok',
    token,
    changed,
    removed,
  });
});

Deno.test('a query sees one state of the calendar, whatever is written meanwhile', async () => {
  const { node, work, stored } = await large();
  await using _ = node;
  const calendar = await work();
  const items = await calendar.all();
  assert(!('kind' in items));
  const seen: string[] = [];
  for await (const { name, etag } of items) {
    if (seen.length === 0) {
      for (const other of stored.keys()) {
        etagOf(await calendar.remove(other, {}));
      }
    }
    assertEquals(etag, stored.get(name)!.etag);
    seen.push(name);
  }
  assertEquals(seen.length, COUNT);
  assertEquals((await listOf(calendar)).items, []);
});

Deno.test('a query that ends early leaves the store as it was', async () => {
  const { node, work } = await large();
  await using _ = node;
  const calendar = await work();
  const items = await calendar.all();
  assert(!('kind' in items));
  for await (const _ of items) break;
  assertEquals((await allOf(calendar)).length, COUNT);
});

Deno.test('one item that does not open fails the whole list', async () => {
  const { node, work, stored } = await large();
  await using _ = node;
  const rev = stored.get('5.ics')!.etag.slice(1).split('~')[0];
  await node.sql(
    'UPDATE revisions SET uid_tag = NULL WHERE rev = ?',
    rev,
  );
  const calendar = await work();
  await assertRejects(() => calendar.list(), OpenError);
  await assertRejects(() => allOf(calendar), OpenError);
  await assertRejects(() => calendar.get([...stored.keys()]), OpenError);
  assertEquals(await calendar.get(['4.ics']), [stored.get('4.ics')!]);
});
