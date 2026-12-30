// The amendments to draft 9 of the Home-Facade API, one after the other.
import { assert, assertEquals } from '@std/assert';
import type { Behind } from '#altay/contract/vault.ts';
import { importRevisions } from '#altay/store/import.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import { parseToken } from '#altay/store/token.ts';
import {
  addToHome,
  allOf,
  asking,
  event,
  giveDevice,
  login,
  newEntry,
  newPhone,
  open,
  type Pair,
  pair,
  shownIn,
  single,
  withCollections,
} from './setup.ts';
import { storeDevice, writeAccess } from '#altay/store/access.ts';
import { pragma } from './temporary.ts';

const BEHIND: Behind = { kind: 'behind', retryAfter: 60 };

/** The link is up: asking brings everything from Home. */
function connect({ home, facade }: Pair): void {
  facade.store.setCatchUp(asking(async () => {
    await importRevisions(facade.store, await home.held());
    return true;
  }));
}

Deno.test('1 a listing without a token catches up while the link is up', async () => {
  await using both = await pair();
  const calendar = await both.atFacade();
  await (await both.atHome()).put('x', event('u'), {});
  assertEquals(await shownIn(calendar), {});
  connect(both);
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
  await (await both.atHome()).put('y', event('v'), {});
  const names = (await allOf(calendar)).map(({ name }) => name);
  assertEquals(names.sort(), ['x', 'y']);
});

Deno.test('1 a listing does not wait for ever, and then shows what is here', async () => {
  await using both = await pair();
  const calendar = await both.atFacade();
  await calendar.put('x', event('u'), {});
  const { facade } = both;
  facade.store.setCatchUp(asking(() => Promise.resolve(false)));
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
});

Deno.test('2 after a 503 for a token, listings of this device and calendar get one too', async () => {
  await using both = await pair();
  const { home, facade, phone, entry } = both;
  const second = await newPhone([entry]);
  await writeAccess(home.store, { devices: [second] });
  await facade.store.write((db) =>
    Promise.resolve(facade.store.commit(() => {
      storeDevice(db, second.record, null);
    }))
  );
  const calendar = await both.atFacade();
  assertEquals((await calendar.list()).kind, 'ok');
  await (await both.atHome()).put('x', event('u'), {});
  const { token } = await both.atHome();
  assertEquals(await calendar.changes(token), BEHIND);
  // A new request of the same device, as GNOME sends it.
  const again = await open(facade, phone, 'work');
  assertEquals(await again.list(), BEHIND);
  assertEquals(await again.all(), BEHIND);
  const other = await open(facade, second, 'work');
  assertEquals((await other.list()).kind, 'ok');
  // It ends when the node has caught up.
  connect(both);
  assertEquals(Object.keys(await shownIn(again)), ['x']);
  facade.store.setCatchUp(null);
  assertEquals((await again.list()).kind, 'ok');
});

Deno.test('2 a refused path counts too, and without a peer it ends', async () => {
  await using both = await pair();
  const { facade, phone } = both;
  await facade.sql('UPDATE devices SET version = version');
  const session = await login(facade, phone);
  assertEquals(await session.collection('later'), BEHIND);
  assert(facade.store.catchUps.wasRefused(phone.record.device, 'later'));
  await (await both.atHome()).put('x', event('u'), {});
  const calendar = await both.atFacade();
  assertEquals(await calendar.changes((await both.atHome()).token), BEHIND);
  assertEquals(await calendar.list(), BEHIND);
  await facade.sql('UPDATE node SET paired = 0');
  assertEquals((await calendar.list()).kind, 'ok');
  assert(!facade.store.catchUps.wasRefused(phone.record.device, 'later'));
});

/** The first question stays open until the test answers it. The next ones run `then`. */
function slowFirst({ facade }: Pair, then: () => Promise<boolean>) {
  const slow = Promise.withResolvers<boolean>();
  const begun = Promise.withResolvers<void>();
  let calls = 0;
  facade.store.setCatchUp(asking(() => {
    if (calls++ > 0) return then();
    begun.resolve();
    return slow.promise;
  }));
  return { begun: begun.promise, answer: slow.resolve };
}

Deno.test('2 a late failure refuses nothing when another request has caught up', async () => {
  await using both = await pair();
  const { home, facade } = both;
  await (await both.atHome()).put('x', event('u'), {});
  const { token } = await both.atHome();
  const calendar = await both.atFacade();
  const link = slowFirst(both, async () => {
    await importRevisions(facade.store, await home.held());
    return true;
  });
  const changes = calendar.changes(token);
  await link.begun;
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
  link.answer(false);
  assertEquals(await changes, { kind: 'invalid-token' });
  facade.store.setCatchUp(null);
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
});

Deno.test('2 a token that is covered by the time of the failure is not refused', async () => {
  await using both = await pair();
  const { home, facade } = both;
  await (await both.atHome()).put('x', event('u'), {});
  const { token } = await both.atHome();
  const calendar = await both.atFacade();
  const link = slowFirst(both, () => Promise.resolve(false));
  const changes = calendar.changes(token);
  await link.begun;
  // The link brings the entries as usual, without any catching up.
  await importRevisions(facade.store, await home.held());
  const [run, seq] = parseToken(token)!.home!.split('.');
  await facade.sql(
    'INSERT INTO peer_runs (run, processed) VALUES (?, ?)',
    run,
    Number(seq),
  );
  link.answer(false);
  assertEquals(await changes, { kind: 'invalid-token' });
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
});

Deno.test('2 a path that has arrived by the time of the failure is not refused', async () => {
  await using both = await pair();
  const { home, facade, phone, entry } = both;
  const next = newEntry('next');
  const changed = await withCollections(phone, [entry, next]);
  await addToHome(home, [next], [changed]);
  const session = await login(facade, phone);
  const link = slowFirst(both, () => Promise.resolve(false));
  const found = session.collection('next');
  await link.begun;
  await importRevisions(facade.store, await home.held());
  await giveDevice(facade, changed);
  link.answer(false);
  const calendar = await found;
  assert(typeof calendar !== 'string' && !('kind' in calendar));
  assertEquals(await shownIn(calendar), {});
});

Deno.test('3 a full disk refuses edits, but never a deletion', async () => {
  let grow: (() => void) | null = null;
  let whole = true;
  let hasRoom = true;
  const reserve: Reserve = {
    refill: () => whole,
    hasRoom: () => whole && hasRoom,
    release: () => {
      whole = false;
      grow?.();
      return grow !== null;
    },
  };
  const { node, phone, work } = await single({ reserve });
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  await calendar.put('y', event('v'), {});
  const before = await shownIn(calendar);
  let pages = 0;
  await node.store.write((db) => {
    pages = pragma(db, 'page_count');
    pragma(db, `max_page_count = ${pages}`);
    grow = () => pragma(db, `max_page_count = ${pages += 4}`);
    return Promise.resolve();
  });
  const big = event('u', 'a'.repeat(200000));
  hasRoom = false;
  assertEquals(node.store.isFull(), false);
  assertEquals(await calendar.put('x', big, {}), { kind: 'storage-full' });
  assertEquals(await shownIn(calendar), before);
  assert(whole);
  assertEquals(node.store.isFull(), true);
  // Enough deletions to need the reserve.
  const session = await login(node, phone);
  for (let i = 0; whole && i < 200; i++) {
    const added = await calendar.put(`n${i}`, event(`n${i}`), {});
    if (added.kind !== 'ok') {
      assertEquals(added.kind, 'storage-full');
      break;
    }
  }
  for (const name of Object.keys(await shownIn(calendar))) {
    assertEquals((await calendar.remove(name, {})).kind, 'ok');
  }
  assert(!whole);
  assertEquals(await shownIn(calendar), {});
  const small = await calendar.put('z', event('z'), {});
  assertEquals(small, { kind: 'storage-full' });
  assertEquals((await session.removeCollection('work')).kind, 'ok');
  // There is space again.
  assertEquals(node.store.isFull(), true);
  whole = hasRoom = true;
  assertEquals(node.store.isFull(), false);
  const { props } = calendar;
  assertEquals((await session.create('calendar', 'new', props)).kind, 'ok');
  const next = await open(node, phone, 'new');
  assertEquals((await next.put('x', event('u'), {})).kind, 'ok');
});

Deno.test('4 without a peer a listing is never behind', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  assertEquals((await calendar.list()).kind, 'ok');
  assertEquals(await allOf(calendar), []);
});
