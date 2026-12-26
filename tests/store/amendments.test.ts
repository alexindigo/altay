// The amendments to draft 9 of the Home-Facade API, one after the other.
import { assert, assertEquals } from '@std/assert';
import type { Behind } from '#altay/contract/vault.ts';
import { importRevisions } from '#altay/store/import.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import {
  allOf,
  closePair,
  event,
  login,
  newPhone,
  open,
  type Pair,
  pair,
  shownIn,
  single,
} from './setup.ts';
import { storeDevice, writeAccess } from '#altay/store/access.ts';
import { pragma } from './temporary.ts';

const BEHIND: Behind = { kind: 'behind', retryAfter: 60 };

/** The link is up: asking brings everything from Home. */
function connect({ home, facade }: Pair): void {
  facade.store.setCatchUp(async () => {
    await importRevisions(facade.store, await home.held());
    return true;
  });
}

Deno.test('1 a listing without a token catches up while the link is up', async () => {
  const both = await pair();
  const calendar = await both.atFacade();
  await (await both.atHome()).put('x', event('u'), {});
  assertEquals(await shownIn(calendar), {});
  connect(both);
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
  await (await both.atHome()).put('y', event('v'), {});
  const names = (await allOf(calendar)).map(({ name }) => name);
  assertEquals(names.sort(), ['x', 'y']);
  await closePair(both);
});

Deno.test('1 a listing does not wait for ever, and then shows what is here', async () => {
  const both = await pair();
  const calendar = await both.atFacade();
  await calendar.put('x', event('u'), {});
  const { facade } = both;
  facade.store.setCatchUp(() => Promise.resolve(false));
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
  await closePair(both);
});

Deno.test('2 after a 503 for a token, listings of this device and calendar get one too', async () => {
  const both = await pair();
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
  await closePair(both);
});

Deno.test('2 a refused path counts too, and without a peer it ends', async () => {
  const both = await pair();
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
  await closePair(both);
});

Deno.test('3 a full disk refuses edits, but never a deletion', async () => {
  let grow: (() => void) | null = null;
  let whole = true;
  const reserve: Reserve = {
    refill: () => whole,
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
  assertEquals(await calendar.put('x', big, {}), { kind: 'storage-full' });
  assertEquals(await shownIn(calendar), before);
  assert(whole);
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
  whole = true;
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
