import { assert, assertEquals, assertRejects } from '@std/assert';
import { parseEtag } from '#altay/crypto/etag.ts';
import { clean, KEEP_MS } from '#altay/store/clean.ts';
import { rows } from '#altay/store/database.ts';
import { loadRevision } from '#altay/store/revisions.ts';
import {
  asking,
  conflictsIn,
  DAY,
  etagOf,
  event,
  exchange,
  login,
  pair,
  requireConsistent,
  shownIn,
  single,
  type TestNode,
} from './setup.ts';

const items = (node: TestNode) =>
  node.read((db) =>
    rows(db, "SELECT 1 FROM revisions WHERE kind <> 'props'").length
  );

Deno.test('history stays for 180 days, and the shown version for ever', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u', '1'), {});
  const last = etagOf(await calendar.put('x', event('u', '2'), {}));
  node.clock.tick(KEEP_MS - 1);
  await clean(node.store);
  assertEquals(await items(node), 2);
  node.clock.tick(1);
  await clean(node.store);
  assertEquals(await items(node), 1);
  assertEquals(await shownIn(calendar), { x: last });
  node.clock.tick(9 * KEEP_MS);
  await clean(node.store);
  assertEquals(await shownIn(calendar), { x: last });
  await requireConsistent(node);
});

Deno.test('an old event that is edited or deleted keeps its last version for 180 days', async () => {
  for (const change of ['edited', 'deleted']) {
    const { node, work } = await single();
    await using _ = node;
    const calendar = await work();
    const first = etagOf(await calendar.put('x', event('u', 'good'), {}));
    const rev = parseEtag(first)!.rev;
    node.clock.tick(KEEP_MS + 20 * DAY);
    if (change === 'edited') await calendar.put('x', event('u', 'wrong'), {});
    else await calendar.remove('x', {});
    const kept = () => node.read((db) => loadRevision(db, rev) !== null);
    await clean(node.store);
    assert(await kept());
    node.clock.tick(KEEP_MS / 2);
    // A later edit does not make it stay longer.
    await calendar.put('x', event('u', 'again'), {});
    node.clock.tick(KEEP_MS / 2 - 1);
    await clean(node.store);
    assert(await kept());
    node.clock.tick(1);
    await clean(node.store);
    assert(!await kept());
    assertEquals(Object.keys(await shownIn(calendar)), ['x']);
  }
});

Deno.test('a deleted object goes as a whole, with the name it was renamed from', async () => {
  const { node, phone, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  const session = await login(node, phone);
  const at = (name: string) => ({ path: 'work', name });
  await session.move(at('x'), at('y'), {}, false);
  await calendar.put('other', event('v'), {});
  node.clock.tick(DAY);
  await calendar.remove('y', {});
  node.clock.tick(KEEP_MS - 1);
  await clean(node.store);
  // `x` is gone since yesterday. `y` can still be restored: its content and its deletion are here.
  assertEquals(await items(node), 3);
  const { token } = await work();
  assertEquals((await calendar.changes(token)).kind, 'ok');
  node.clock.tick(1);
  await clean(node.store);
  assertEquals(await items(node), 1);
  assertEquals(Object.keys(await shownIn(calendar)), ['other']);
  // Nobody knows the names any more, so only a full list helps.
  assertEquals(await calendar.changes(token), { kind: 'invalid-token' });
  const next = (await work()).token;
  assertEquals((await calendar.changes(next)).kind, 'ok');
  await requireConsistent(node);
});

Deno.test('what the peer does not have is always kept', async () => {
  await using both = await pair();
  const { facade, clock } = both;
  facade.store.setCatchUp(asking(() => Promise.resolve(true)));
  const calendar = await both.atFacade();
  await calendar.put('x', event('u', '1'), {});
  await calendar.put('x', event('u', '2'), {});
  await calendar.put('y', event('v'), {});
  await calendar.remove('y', {});
  clock.tick(2 * KEEP_MS);
  await clean(facade.store, { history: 0 });
  assertEquals(await items(facade), 4);
  // Now the peer has the first version, but not the one that replaces it.
  const seq = await facade.read((db) =>
    rows<{ seq: number }>(
      db,
      "SELECT seq FROM log WHERE type = 'revision' ORDER BY seq",
    )[0].seq
  );
  await facade.confirm(seq);
  await clean(facade.store, { history: 0 });
  assertEquals(await items(facade), 4);
  await facade.confirm();
  await clean(facade.store, { history: 0 });
  // The old versions of both; the deletion itself waits for its 180 days.
  assertEquals(await items(facade), 2);
  clock.tick(KEEP_MS);
  await clean(facade.store);
  assertEquals(await items(facade), 1);
});

Deno.test('a deletion waits until the node has caught up, and the clean-up asks for it', async () => {
  await using both = await pair();
  const { facade, clock } = both;
  await (await both.atFacade()).put('x', event('u'), {});
  await (await both.atFacade()).remove('x', {});
  await exchange(both);
  let asked = 0;
  let up = true;
  facade.store.setCatchUp(asking(() => {
    asked++;
    return Promise.resolve(up);
  }));
  // Too early to count: the deletion became shared in this moment.
  assert(await facade.store.catchUps.now());
  up = false;
  clock.tick(KEEP_MS);
  await clean(facade.store, { history: 2 * KEEP_MS });
  assertEquals([asked, await items(facade)], [2, 2]);
  up = true;
  await clean(facade.store, { history: 2 * KEEP_MS });
  assertEquals([asked, await items(facade)], [3, 0]);
  await clean(facade.store);
  assertEquals(asked, 3);
});

Deno.test('a deletion takes along the duplicate that it replaced under another name', async () => {
  await using both = await pair();
  const { home, clock } = both;
  await (await both.atFacade()).put('two', event('same'), {});
  clock.tick();
  await (await both.atHome()).put('one', event('same'), {});
  await exchange(both);
  await (await both.atHome()).remove('one', {});
  await exchange(both);
  clock.tick(KEEP_MS);
  // It has caught up already, so the deletion goes first, before any history.
  home.store.setCatchUp(asking(() => Promise.resolve(true)));
  assert(await home.store.catchUps.now());
  await clean(home.store);
  assertEquals(await items(home), 0);
  assertEquals(await shownIn(await both.atHome()), {});
  await requireConsistent(home);
});

Deno.test('a deletion after several renames leaves nothing that could come back', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  await (await work()).put('a', event(null), {});
  const session = await login(node, phone);
  const at = (name: string) => ({ path: 'work', name });
  await session.move(at('a'), at('b'), {}, false);
  await session.move(at('b'), at('c'), {}, false);
  node.clock.tick(DAY);
  await (await work()).remove('c', {});
  // The deletions of `a` and `b` go a day earlier, then only this one is left to hold them back.
  for (const time of [KEEP_MS - DAY, DAY]) {
    node.clock.tick(time);
    await clean(node.store);
    assertEquals(await shownIn(await work()), {});
    assertEquals(await conflictsIn(node, entry.id), []);
  }
  assertEquals(await items(node), 0);
});

Deno.test('Home does not shorten its history', async () => {
  const { node } = await single();
  await using _ = node;
  await assertRejects(() => clean(node.store, { history: 0 }), Error, 'Home');
});
