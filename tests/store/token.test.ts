import { assert, assertEquals, assertNotEquals } from '@std/assert';
import { formatEtag } from '#altay/crypto/etag.ts';
import { markOf, newId } from '#altay/crypto/ids.ts';
import { clean, KEEP_MS } from '#altay/store/clean.ts';
import type { Changes } from '#altay/contract/vault.ts';
import type { Database } from '#altay/store/database.ts';
import { importRevisions } from '#altay/store/import.ts';
import type { Store } from '#altay/store/store.ts';
import {
  covers,
  formatToken,
  isAccepted,
  isCurrent,
  parseToken,
} from '#altay/store/token.ts';
import {
  addToHome,
  closePair,
  etagOf,
  event,
  listOf,
  newEntry,
  open,
  pair,
  shownIn,
  single,
  type TestNode,
  withCollections,
} from './setup.ts';

Deno.test('a token is read as it was written', () => {
  const token = { id: newId(), view: newId(), pos: 12 };
  const home = `${newId()}.3`;
  for (
    const full of [
      { ...token, home, facade: null },
      { ...token, home: null, facade: home },
    ]
  ) assertEquals(parseToken(formatToken(full)), full);
  const text = formatToken({ ...token, home, facade: null });
  assertEquals(
    text,
    `urn:altay:sync:1:${token.id}:${token.view}:12:${home}:-`,
  );
});

Deno.test('everything else is no token', () => {
  const [id, view] = [newId(), newId()];
  const good = `urn:altay:sync:1:${id}:${view}:1:-:-`;
  assertEquals(parseToken(good)?.pos, 1);
  const wrong = [
    '',
    good.toUpperCase(),
    good.replace('sync:1', 'sync:2'),
    `${good}:-`,
    good.replace(':1:-', ':01:-'),
    good.replace(':1:-', ':-1:-'),
    good.replace(':1:-', ':99999999999999999999:-'),
    good.replace(id, 'x'),
    good.replace(/-$/, 'x.1'),
    good.replace(/-$/, ''),
  ];
  for (const text of wrong) assertEquals(parseToken(text), null);
});

Deno.test('what a token covers, and when it is accepted and current', async () => {
  const both = await pair();
  const { home, facade, entry } = both;
  const { id } = entry;
  const ask = (
    node: TestNode,
    question: (store: Store, db: Database) => boolean,
  ) => node.read((db) => question(node.store, db));
  await (await both.atHome()).put('x', event('u'), {});
  const text = (await both.atHome()).token;
  const token = parseToken(text)!;
  assert(await ask(home, (store, db) => covers(store, db, token)));
  assert(!await ask(facade, (store, db) => covers(store, db, token)));
  const later = { ...token, pos: token.pos + 1 };
  const other = { ...token, id: newId() };
  const view = { ...token, view: newId() };
  const accepted = (one: typeof token) =>
    ask(home, (store, db) => isAccepted(store, db, id, one));
  assert(await accepted(token));
  for (const wrong of [later, other, view]) assert(!await accepted(wrong));
  await home.sql('UPDATE collections SET floor = ?', token.pos);
  assert(await accepted(token));
  await home.sql('UPDATE collections SET floor = ?', token.pos + 1);
  assert(!await accepted(token));
  await home.sql('UPDATE collections SET floor = 0');
  const current = () =>
    ask(home, (store, db) => isCurrent(store, db, id, text));
  assert(await current());
  assert(!await ask(home, (store, db) => isCurrent(store, db, id, 'no')));
  await (await both.atHome()).put('y', event('v'), {});
  assert(!await current());
  assert(await accepted(token));
  await closePair(both);
});

Deno.test('a write in one calendar leaves the token of another one alone', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const other = newEntry('other');
  const both = await withCollections(phone, [entry, other]);
  await addToHome(node, [other], [both]);
  const there = await open(node, phone, 'other');
  await there.put('a', event('a'), {});
  const { token } = await open(node, phone, 'other');
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  await calendar.setProps({ color: '#123456' });
  await calendar.remove('x', {});
  assertEquals((await open(node, phone, 'other')).token, token);
  assertEquals((await listOf(there)).token, token);
  const nothing: Changes = { kind: 'ok', token, changed: [], removed: [] };
  assertEquals(await there.changes(token), nothing);
  const etag = etagOf(await there.put('b', event('b'), {}));
  const changes = await there.changes(token);
  assert(changes.kind === 'ok');
  assertEquals(changes.changed, [{ name: 'b', etag }]);
});

Deno.test('a token made right after a clean-up is accepted', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  await calendar.remove('x', {});
  const { token: old } = await work();
  node.clock.tick(KEEP_MS);
  await clean(node.store);
  const { token } = await work();
  assertNotEquals(token, old);
  assertEquals(await calendar.changes(old), { kind: 'invalid-token' });
  const nothing: Changes = { kind: 'ok', token, changed: [], removed: [] };
  assertEquals(await calendar.changes(token), nothing);
  // A clean-up that removes nothing changes nothing.
  await clean(node.store);
  assertEquals((await work()).token, token);
});

Deno.test('every kind of change gives the collection another token', async () => {
  const both = await pair();
  const { home, facade } = both;
  const there = await both.atFacade();
  let last = (await both.atHome()).token;
  const mustChange = async (what: string) => {
    const { token } = await both.atHome();
    assertNotEquals(token, last, what);
    // Positions of the logs alone would hide a missing `pos`.
    const [before, now] = [parseToken(last)!, parseToken(token)!];
    assert(now.pos > before.pos, what);
    const next = await (await both.atHome()).changes(token);
    assertEquals(next.kind, 'ok', what);
    last = token;
  };
  const calendar = await both.atHome();
  const latest = async () => (await facade.held()).slice(-1);
  await calendar.put('x', event('u'), {});
  await mustChange('a new item');
  await calendar.put('x', event('u', 'again'), {});
  await mustChange('an edit');
  await calendar.setProps({ color: '#123456' });
  await mustChange('properties');
  await there.put('y', event('v'), {});
  await importRevisions(home.store, await latest());
  await mustChange('an import');
  // The better of two items with one UID hides the other (7.3).
  both.clock.tick();
  await there.put('z', event('u'), {});
  await importRevisions(home.store, await latest());
  assertEquals(Object.keys(await shownIn(calendar)), ['y', 'z']);
  await mustChange('an item that is hidden');
  // A deletion that knew only `z`, and `x` is shown again.
  const [{ rev }] = await latest();
  const known = { rev: `${newId()}.1`, replaces: [await markOf(rev)] };
  both.clock.tick();
  await calendar.remove('z', { match: [formatEtag(known)] });
  assertEquals(Object.keys(await shownIn(calendar)), ['x', 'y']);
  await mustChange('an item that is shown again');
  await there.put('w', event('w'), {});
  const [refused] = await latest();
  const wrong = { ...refused, time: refused.time + 1 };
  await importRevisions(home.store, [wrong]);
  await mustChange('a rejected revision');
  await calendar.remove('x', {});
  await mustChange('a deletion');
  await closePair(both);
});
