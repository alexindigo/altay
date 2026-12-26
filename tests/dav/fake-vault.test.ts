import { assertEquals, assertRejects } from '@std/assert';
import type { Collection, Session } from '#altay/contract/vault.ts';
import { FakeVault } from '#altay/testing/fake-vault.ts';
import { event, family, PASSWORD } from './samples.ts';

const TYPE = 'text/calendar';

async function open(
  vault: FakeVault,
  user = 'anna',
  path = 'work',
): Promise<[Session, Collection]> {
  const session = (await vault.unlock(user, PASSWORD))!;
  const collection = await session.collection(path);
  if (collection === 'not-found' || 'kind' in collection) {
    throw new Error('no collection');
  }
  return [session, collection];
}

Deno.test('the store in memory: several ETags and tokens as conditions', async () => {
  const [session, work] = await open(family());
  const item = { contentType: TYPE, body: event('a') };
  const first = await work.put('a', item, { noneMatch: '*' });
  assertEquals(first.kind, 'ok');
  const { etag: old } = first as { etag: string };
  const { etag } = await work.put('a', item, { match: [old] }) as {
    etag: string;
  };
  const kind = async (when: Parameters<Collection['put']>[2]) =>
    (await work.put('a', item, when)).kind;
  assertEquals(await kind({ match: [old] }), 'precondition-failed');
  assertEquals(await kind({ match: [] }), 'precondition-failed');
  assertEquals(await kind({ token: work.token }), 'precondition-failed');
  assertEquals(await kind({ noneMatch: [etag] }), 'precondition-failed');
  const now = (await session.collection('work')) as Collection;
  assertEquals(await kind({ token: now.token }), 'ok');
  assertEquals((await work.remove('none', {})).kind, 'not-found');
  assertEquals((await work.remove('none', { match: ['"far"'] })).kind, 'ok');
});

Deno.test('the store in memory: changes since a token', async () => {
  const [, work] = await open(family());
  await work.put('a', { contentType: TYPE, body: event('a') }, {});
  await work.put('b', { contentType: TYPE, body: event('b') }, {});
  await work.remove('b', {});
  const changes = await work.changes(work.token);
  if (changes.kind !== 'ok') throw new Error(changes.kind);
  assertEquals(changes.changed.map(({ name }) => name), ['a']);
  assertEquals(changes.removed, ['b']);
  assertEquals((await work.changes('x')).kind, 'invalid-token');
});

Deno.test('the store in memory: sharing and roles', async () => {
  const vault = family({ role: 'facade' });
  const [session, club] = await open(vault, 'anna', 'club');
  const item = { contentType: TYPE, body: event('a') };
  assertEquals((await club.put('a', item, {})).kind, 'read-only');
  const [, own] = await open(vault, 'ben', 'club');
  assertEquals((await own.put('a', item, {})).kind, 'ok');
  assertEquals((await club.get(['a', 'b'])).map((entry) => entry?.name), [
    'a',
    undefined,
  ]);
  assertEquals((await session.removeCollection('work')).kind, 'needs-home');
  assertEquals(await vault.unlock('anna', 'wrong'), null);
});

Deno.test('a refused edit is kept once, and only from somebody who may write', async () => {
  const vault = new FakeVault();
  vault.addUser('zoe', 'secret');
  vault.addUser('max', 'secret');
  vault.addCollection('zoe', 'calendar', 'work');
  vault.share('zoe', 'work', 'max', 'read');
  const open = async (user: string) => {
    const found = await (await vault.unlock(user, 'secret'))!
      .collection('work');
    if (typeof found === 'string' || 'kind' in found) throw new Error('none');
    return found;
  };
  const [work, reading] = [await open('zoe'), await open('max')];
  const item = (body: string) => ({ contentType: 'text/calendar', body });
  await work.put('x', item('now'), {});
  const { token } = await open('zoe');
  assertEquals(await work.keepRefused('x', item('now')), { kind: 'not-kept' });
  assertEquals(await work.keepRefused('x', item('old')), { kind: 'kept' });
  assertEquals(await work.keepRefused('x', item('old')), { kind: 'not-kept' });
  assertEquals(await reading.keepRefused('x', item('no')), {
    kind: 'not-kept',
  });
  vault.setFull(true);
  assertEquals((await work.keepRefused('x', item('y'))).kind, 'failed');
  const kept = [{ path: 'work', name: 'x', item: item('old') }];
  assertEquals(vault.refused, kept);
  assertEquals((await open('zoe')).token, token);
  // The same name and path of somebody else is another calendar.
  vault.setFull(false);
  vault.addUser('ann', 'secret');
  vault.addCollection('ann', 'calendar', 'work');
  const other = await open('ann');
  assertEquals(await other.keepRefused('x', item('old')), { kind: 'kept' });
});

Deno.test('a broken store fails for sessions that are open already', async () => {
  const vault = family();
  const [session, work] = await open(vault);
  const item = { contentType: TYPE, body: event('a') };
  const place = { path: 'work', name: 'a' };
  const calls: (() => Promise<unknown>)[] = [
    () => vault.unlock('anna', PASSWORD),
    () => session.collections(),
    () => session.collection('work'),
    () => session.create('calendar', 'new', work.props),
    () => session.move(place, { ...place, name: 'b' }, {}, true),
    () => session.removeCollection('work'),
    () => work.setProps({ displayName: 'X' }),
    () => work.list(),
    () => work.get(['a']),
    () => work.all(),
    () => work.put('a', item, {}),
    () => work.remove('a', {}),
    () => work.changes(work.token),
  ];
  vault.setBroken(true);
  for (const call of calls) await assertRejects(call, Error, 'secret detail');
  // The contract says that this one never throws.
  assertEquals((await work.keepRefused('a', item)).kind, 'failed');
  vault.setBroken(false);
  const now = await session.collection('work') as Collection;
  assertEquals([now.token, now.props], [work.token, work.props]);
});
