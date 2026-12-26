import { assert, assertEquals } from '@std/assert';
import { newId } from '#altay/crypto/ids.ts';
import type { Database } from '#altay/store/database.ts';
import type { Store } from '#altay/store/store.ts';
import {
  covers,
  formatToken,
  isAccepted,
  isCurrent,
  parseToken,
} from '#altay/store/token.ts';
import { closePair, event, pair, type TestNode } from './setup.ts';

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
