// Every kind of answer of the `Vault`.
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
} from '@std/assert';
import type { Behind, Result } from '#altay/contract/vault.ts';
import { MAX_ITEM_BYTES } from '#altay/contract/vault.ts';
import { newId } from '#altay/crypto/ids.ts';
import { storeDevice, writeAccess } from '#altay/store/access.ts';
import { importRevisions } from '#altay/store/import.ts';
import { NotNowError } from '#altay/contract/vault.ts';
import { AccessLostError } from '#altay/store/place.ts';
import { NotFilledError } from '#altay/store/vault.ts';
import {
  addToHome,
  allOf,
  asking,
  dump,
  etagOf,
  event,
  exchange,
  listOf,
  login,
  newEntry,
  newPhone,
  open,
  pair,
  propsNamed,
  requireConsistent,
  shownIn,
  single,
  TestNode,
  USER,
  withCollections,
} from './setup.ts';

const kind = (answer: Result | Behind | string) =>
  typeof answer === 'string' ? answer : answer.kind;

Deno.test('unlock takes only the right name and password', async () => {
  const { node, phone } = await single();
  await using _ = node;
  const session = await login(node, phone);
  assertEquals(session.username, USER);
  assertEquals(session.account, phone.account);
  assertEquals(session.device, phone.record.device);
  const typed = phone.password.toUpperCase().replaceAll('-', ' ');
  assert(await node.vault.unlock(USER, typed) !== null);
  assertEquals(await node.vault.unlock('somebody', phone.password), null);
  assertEquals(await node.vault.unlock(USER, 'short'), null);
  const other = await newPhone([]);
  assertEquals(await node.vault.unlock(USER, other.password), null);
});

Deno.test('a Facade that was never filled answers nobody', async () => {
  await using node = new TestNode({ role: 'facade' });
  const phone = await newPhone([]);
  await assertRejects(
    () => node.vault.unlock(USER, phone.password),
    NotFilledError,
  );
});

Deno.test('apps are told to ask again when there is no answer now', () => {
  assert(new NotFilledError() instanceof NotNowError);
  assert(new AccessLostError() instanceof NotNowError);
});

Deno.test('an item is stored as sent, listed, read and deleted', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  const item = event('u1', 'caf\u00e9 \u{1F382}');
  const result = await calendar.put('a 1.ics', item, {});
  assertEquals(result, { kind: 'ok', etag: etagOf(result), created: true });
  const stored = { name: 'a 1.ics', etag: etagOf(result), uid: 'u1', ...item };
  assertEquals(await calendar.get(['no', 'a 1.ics', '', 'a/b']), [
    null,
    stored,
    null,
    null,
  ]);
  assertEquals(await allOf(calendar), [stored]);
  const again = await calendar.put('a 1.ics', event('u1', 'new'), {
    match: [etagOf(result)],
  });
  assertEquals(kind(again), 'ok');
  assert(again.kind === 'ok' && !again.created);
  assertNotEquals(etagOf(again), etagOf(result));
  assertEquals(await shownIn(calendar), { 'a 1.ics': etagOf(again) });
  assertEquals(await calendar.remove('a 1.ics', {}), {
    kind: 'ok',
    etag: null,
    created: false,
  });
  assertEquals(await shownIn(calendar), {});
  await requireConsistent(node);
});

Deno.test('conditions of a write', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  const put = async (when: Parameters<typeof calendar.put>[2], name = 'x') =>
    kind(await calendar.put(name, event(name), when));
  const failed = 'precondition-failed';
  assertEquals(await put({ match: '*' }), failed);
  assertEquals(await put({ noneMatch: '*' }), 'ok');
  assertEquals(await put({ noneMatch: '*' }), failed);
  const old = (await shownIn(calendar)).x;
  assertEquals(await put({ noneMatch: [old] }), failed);
  assertEquals(await put({ match: '*', noneMatch: ['"other"'] }), 'ok');
  assertEquals(await put({ match: [old] }), failed);
  assertEquals(await put({ match: ['"foreign"', `W/${old}`] }), failed);
  const now = (await shownIn(calendar)).x;
  assertEquals(await put({ match: [old, now] }), 'ok');
  assertEquals(kind(await calendar.remove('x', { match: [now] })), failed);
  assertEquals(kind(await calendar.remove('x', { match: '*' })), 'ok');
  assertEquals(kind(await calendar.remove('x', { match: '*' })), failed);
  assertEquals(kind(await calendar.remove('x', {})), 'not-found');
  assertEquals(kind(await calendar.remove('', {})), 'not-found');
});

Deno.test('a token as condition fails once this collection changed', async () => {
  const { node, work, entry, phone } = await single();
  await using _ = node;
  const other = newEntry('other');
  await addToHome(node, [other], [
    await withCollections(phone, [entry, other]),
  ]);
  const { token } = await work();
  await (await open(node, phone, 'other')).put('b', event('b'), {});
  const calendar = await work();
  assertEquals(kind(await calendar.put('x', event('u'), { token })), 'ok');
  assertEquals(
    kind(await calendar.put('x', event('u'), { token })),
    'precondition-failed',
  );
  assertEquals(
    kind(await calendar.remove('x', { token: 'nonsense' })),
    'precondition-failed',
  );
});

Deno.test('one UID has one name, and an update keeps the UID', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  assertEquals(await calendar.put('y', event('u'), {}), {
    kind: 'uid-conflict',
    name: 'x',
  });
  assertEquals(kind(await calendar.put('x', event('v'), {})), 'uid-changed');
  assertEquals(kind(await calendar.put('x', event(null), {})), 'uid-changed');
  await calendar.remove('x', {});
  assertEquals(kind(await calendar.put('y', event('u'), {})), 'ok');
  assertEquals(kind(await calendar.put('x', event('v'), {})), 'ok');
  assertEquals(kind(await calendar.put('n1', event(null), {})), 'ok');
  assertEquals(kind(await calendar.put('n2', event(null), {})), 'ok');
});

Deno.test('data that cannot be stored', async () => {
  const { node, work } = await single();
  await using _ = node;
  const calendar = await work();
  const put = async (name: string, item = event('u')) =>
    kind(await calendar.put(name, item, {}));
  assertEquals(await put('a/b'), 'invalid-data');
  assertEquals(await put('\ud800'), 'invalid-data');
  assertEquals(await put('x', event('u', '\ud800')), 'invalid-data');
  const { body } = event('u');
  assertEquals(await put('x', { contentType: 'x', body: '' }), 'invalid-data');
  const contact = { contentType: 'text/vcard', body };
  assertEquals(await put('x', contact), 'invalid-data');
  const long = 'a'.repeat(MAX_ITEM_BYTES);
  assertEquals(await put('x', event('u', long)), 'too-large');
  const fits = long.slice(event('u').body.length);
  assertEquals(await put('x', event('u', fits)), 'ok');
  assertEquals((await calendar.get(['x']))[0]?.body.length, MAX_ITEM_BYTES);
  // The name is part of the header, which has its own limit.
  assertEquals(await put('n'.repeat(70000), event('w')), 'too-large');
  assertEquals(
    kind(await calendar.setProps({ displayName: '\ud800' })),
    'invalid-data',
  );
});

Deno.test('a phone that may only read', async () => {
  const { node, entry } = await single();
  await using _ = node;
  const reader = await newPhone([{ ...entry, access: 'read' }]);
  await writeAccess(node.store, { devices: [reader] });
  const calendar = await open(node, reader, 'work');
  const session = await login(node, reader);
  const to = { path: 'work', name: 'y' };
  const refused = [
    await calendar.put('x', event('u'), {}),
    await calendar.remove('x', {}),
    await calendar.setProps({ color: '#fff' }),
    await session.removeCollection('work'),
    await session.move({ path: 'work', name: 'x' }, to, {}, true),
  ];
  assertEquals(refused.map(kind), refused.map(() => 'read-only'));
  assertEquals(await shownIn(calendar), {});
});

Deno.test('access is checked again inside the write', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const calendar = await work();
  const reading = await withCollections(phone, [{ ...entry, access: 'read' }]);
  const slow = writeAccess(node.store, { devices: [reading] });
  const late = calendar.put('x', event('u'), {});
  await slow;
  assertEquals(kind(await late), 'read-only');
  await writeAccess(node.store, {
    devices: [await withCollections(reading, [])],
  });
  assertEquals(kind(await calendar.put('x', event('u'), {})), 'not-found');
  assertEquals(kind(await calendar.remove('x', {})), 'not-found');
  // Never an empty list: the app would delete everything.
  await assertRejects(() => calendar.list(), AccessLostError);
  await assertRejects(() => calendar.get(['x']), AccessLostError);
  await assertRejects(() => calendar.changes(calendar.token), AccessLostError);
  await assertRejects(() => allOf(calendar), AccessLostError);
});

Deno.test('a device that is removed during its request can do nothing more', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const second = await newPhone([entry], phone.account);
  await writeAccess(node.store, { devices: [second] });
  const calendar = await work();
  await calendar.put('x', event('u'), {});
  const session = await login(node, phone);
  const { device } = phone.record;
  await node.sql('DELETE FROM devices WHERE device = ?', device);
  await node.sql("INSERT INTO removed VALUES (?, 'device')", device);
  const before = await dump(node);
  const at = (name: string) => ({ path: 'work', name });
  const tries = [
    () => session.create('calendar', 'new', propsNamed('New')),
    () => session.collections(),
    () => session.collection('work'),
    () => session.collection('none'),
    () => session.removeCollection('work'),
    () => session.move(at('x'), at('y'), {}, false),
    () => calendar.put('x', event('u'), {}),
    () => calendar.remove('x', {}),
    () => calendar.setProps({ color: '#123456' }),
    () => calendar.list(),
  ];
  for (const attempt of tries) {
    await assertRejects(async () => void await attempt(), AccessLostError);
  }
  assertEquals(await dump(node), before);
});

Deno.test('a device without calendars has an empty list', async () => {
  const { node } = await single();
  await using _ = node;
  const empty = await newPhone([]);
  await writeAccess(node.store, { devices: [empty] });
  assertEquals(await (await login(node, empty)).collections(), []);
});

Deno.test('properties change one by one, and the components stay', async () => {
  const { node, work } = await single();
  await using _ = node;
  const before = await work();
  const change = { color: '#ff8800', components: ['VTODO'] };
  assertEquals(await before.setProps(change), {
    kind: 'ok',
    etag: null,
    created: false,
  });
  const { props, token } = await work();
  assertEquals(props, { ...propsNamed('work'), color: '#ff8800' });
  assertNotEquals(token, before.token);
  assertEquals(await (await work()).changes(before.token), {
    kind: 'ok',
    token,
    changed: [],
    removed: [],
  });
});

Deno.test('a new calendar reaches every device of the account', async () => {
  const { node, phone, entry } = await single();
  await using _ = node;
  const second = await newPhone([entry], phone.account);
  const stranger = await newPhone([entry], newId(), 'somebody');
  await writeAccess(node.store, { devices: [second, stranger] });
  const session = await login(node, phone);
  const create = async (path: string, props = propsNamed('New')) =>
    kind(await session.create('calendar', path, props));
  assertEquals(await create('Upper'), 'invalid-data');
  assertEquals(await create('new', propsNamed('\ud800')), 'invalid-data');
  assertEquals(await create('new'), 'ok');
  assertEquals(await create('new'), 'exists');
  for (const one of [phone, second]) {
    const calendar = await open(node, one, 'new');
    assertEquals(calendar.props, propsNamed('New'));
    assertEquals(calendar.access, 'write');
  }
  const others = await node.vault.unlock('somebody', stranger.password);
  assertEquals(await others!.collection('new'), 'not-found');
  assertEquals((await others!.collections()).map(({ path }) => path), ['work']);
  const paths = (await session.collections()).map(({ path }) => path);
  assertEquals(paths, ['work', 'new']);
});

Deno.test('a removed calendar is gone for everybody, for good', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  await (await work()).put('x', event('u'), {});
  const second = await newPhone([{ ...entry, access: 'read' }]);
  await writeAccess(node.store, { devices: [second] });
  const session = await login(node, phone);
  assertEquals(kind(await session.removeCollection('none')), 'not-found');
  assertEquals(kind(await session.removeCollection('work')), 'ok');
  for (const one of [phone, second]) {
    const other = await login(node, one);
    assertEquals(await other.collection('work'), 'not-found');
    assertEquals(await other.collections(), []);
  }
  // The name of a path never comes back, nor does the ID.
  const again = await session.create('calendar', 'work', propsNamed('Work'));
  assertEquals(kind(again), 'exists');
  await assertRejects(() => addToHome(node, [{ ...entry, path: 'w2' }], []));
  await requireConsistent(node);
  // Home keeps the content as history.
  const kept = await node.read((db) =>
    db.prepare("SELECT kind FROM revisions WHERE place = 'removed'").all()
      .length
  );
  assertEquals(kept, 2);
});

Deno.test('a Facade leaves calendars to Home, but takes edits', async () => {
  await using both = await pair();
  const session = await login(both.facade, both.phone);
  const created = await session.create('calendar', 'new', propsNamed('New'));
  assertEquals(kind(created), 'needs-home');
  assertEquals(kind(await session.removeCollection('work')), 'needs-home');
  const calendar = await both.atFacade();
  assertEquals(kind(await calendar.setProps({ color: '#000000' })), 'ok');
  assertEquals(kind(await calendar.put('x', event('u'), {})), 'ok');
  await exchange(both);
  assertEquals((await both.atHome()).props.color, '#000000');
  assertEquals(
    await shownIn(await both.atHome()),
    await shownIn(await both.atFacade()),
  );
});

Deno.test('moving between calendars', async () => {
  const { node, phone, entry, work } = await single();
  await using _ = node;
  const other = newEntry('other');
  const contacts = newEntry('people', 'write', 'contacts');
  const entries = [entry, other, contacts];
  const changed = await withCollections(phone, entries);
  await addToHome(node, [other, contacts], [changed]);
  const session = await login(node, phone);
  const from = await work();
  const to = await open(node, phone, 'other');
  const etag = etagOf(await from.put('x', event('u', 'text'), {}));
  const move = async (
    a: [string, string],
    b: [string, string],
    { match, overwrite = false }: { match?: string[]; overwrite?: boolean } =
      {},
  ) => {
    const [source, target] = [a, b].map(([path, name]) => ({ path, name }));
    return await session.move(source, target, { match }, overwrite);
  };
  const x: [string, string] = ['work', 'x'];
  assertEquals(kind(await move(['work', 'no'], ['other', 'x'])), 'not-found');
  assertEquals(kind(await move(['no', 'x'], ['other', 'x'])), 'not-found');
  assertEquals(kind(await move(x, ['other', 'a/b'])), 'invalid-data');
  assertEquals(kind(await move(x, ['people', 'x'])), 'invalid-data');
  assertEquals(kind(await move(x, x, { overwrite: true })), 'exists');
  const stale = `"${newId()}.4~"`;
  const wrong = await move(x, ['other', 'x'], { match: [stale] });
  assertEquals(kind(wrong), 'precondition-failed');
  await to.put('busy', event('u'), {});
  assertEquals(await move(x, ['other', 'x']), {
    kind: 'uid-conflict',
    name: 'busy',
  });
  assertEquals(kind(await move(x, ['other', 'busy'])), 'exists');
  await from.put('own', event('own'), {});
  const before = await shownIn(to);
  for (const place of ['other', 'work']) {
    // Another item is not replaced, neither there nor by a rename.
    const [name, item] = place === 'other' ? ['busy', 'own'] : ['own', 'x'];
    const other = await move(['work', item], [place, name], {
      overwrite: true,
    });
    assertEquals(kind(other), 'uid-changed');
  }
  assertEquals(await shownIn(to), before);
  assertEquals(Object.keys(await shownIn(from)), ['own', 'x']);
  await from.remove('own', {});
  const done = await move(x, ['other', 'busy'], {
    match: [etag],
    overwrite: true,
  });
  assertEquals(done, { kind: 'ok', etag: etagOf(done), created: false });
  assertEquals(await shownIn(from), {});
  assertEquals(await shownIn(to), { busy: etagOf(done) });
  assertEquals((await to.get(['busy']))[0]?.body, event('u', 'text').body);
  await requireConsistent(node);
});

Deno.test('between calendars the new item is logged first, in a rename the deletion', async () => {
  await using both = await pair();
  const { home, phone, entry } = both;
  const other = newEntry('other');
  await addToHome(home, [other], [
    await withCollections(phone, [entry, other]),
  ]);
  const calendar = await both.atHome();
  await calendar.put('x', event('u'), {});
  const session = await login(home, phone);
  const at = (path: string, name: string) => ({ path, name });
  await session.move(at('work', 'x'), at('work', 'y'), {}, false);
  await session.move(at('work', 'y'), at('other', 'y'), {}, false);
  const kinds = await home.read((db) =>
    db.prepare(
      `SELECT r.kind, r.collection FROM log JOIN revisions r ON r.rev = log.rev
       ORDER BY seq DESC LIMIT 4`,
    ).all().reverse().map((one) => [one.kind, one.collection])
  );
  assertEquals(kinds, [
    ['deleted', entry.id],
    ['item', entry.id],
    ['item', other.id],
    ['deleted', entry.id],
  ]);
});

Deno.test('a renamed item cannot come back under its old name', async () => {
  await using both = await pair();
  // Without a UID, or the old name would be hidden as a duplicate anyway.
  const calendar = await both.atHome();
  const old = etagOf(await calendar.put('x', event(null), {}));
  await exchange(both);
  const session = await login(both.home, both.phone);
  const at = (name: string) => ({ path: 'work', name });
  const moved = await session.move(at('x'), at('y'), { match: [old] }, false);
  // Even if only the new item arrives, the old one is replaced.
  const [renamed] = (await both.home.held()).slice(-1);
  await importRevisions(both.facade.store, [renamed]);
  assertEquals(await shownIn(await both.atFacade()), { y: etagOf(moved) });
  await exchange(both);
  assertEquals(await shownIn(await both.atFacade()), { y: etagOf(moved) });
});

Deno.test('changes since a token, and every other answer to one', async () => {
  const { node, phone, work } = await single();
  await using _ = node;
  const calendar = await work();
  await calendar.put('a', event('a'), {});
  await calendar.put('b', event('b'), {});
  const { token } = await listOf(calendar);
  assertEquals(token, (await work()).token);
  const b = etagOf(await calendar.put('b', event('b', 'new'), {}));
  const c = etagOf(await calendar.put('c', event('c'), {}));
  await calendar.remove('a', {});
  const changes = await calendar.changes(token);
  assertEquals(changes, {
    kind: 'ok',
    token: (await work()).token,
    changed: [{ name: 'b', etag: b }, { name: 'c', etag: c }],
    removed: ['a'],
  });
  for (const wrong of ['', 'urn:altay:sync:1:x', token.slice(0, -1)]) {
    assertEquals(await calendar.changes(wrong), { kind: 'invalid-token' });
  }
  node.store.newView();
  assertEquals(await calendar.changes(token), { kind: 'invalid-token' });
  const { token: next } = await work();
  await node.restart();
  const after = await open(node, phone, 'work');
  assertEquals(await after.changes(next), { kind: 'invalid-token' });
});

Deno.test('a token that knows more than this node, with and without the link', async () => {
  await using both = await pair();
  const { home, facade, phone } = both;
  await (await both.atHome()).put('x', event('u'), {});
  const { token } = await both.atHome();
  const calendar = await both.atFacade();
  const behind: Behind = { kind: 'behind', retryAfter: 60 };
  assertEquals(await calendar.changes(token), behind);
  facade.store.setCatchUp(asking(() => Promise.resolve(false)));
  assertEquals(await calendar.changes(token), behind);
  facade.store.setCatchUp(asking(async () => {
    await importRevisions(facade.store, await home.held());
    return true;
  }));
  // Caught up: another node's token gets a full list, which is not older.
  assertEquals(await calendar.changes(token), { kind: 'invalid-token' });
  assertEquals(Object.keys(await shownIn(calendar)), ['x']);
  const session = await login(facade, phone);
  assertEquals(await session.collection('new'), 'not-found');
  facade.store.setCatchUp(null);
  assertEquals(await session.collection('new'), behind);
  // Without a peer nothing waits.
  await facade.sql('UPDATE node SET paired = 0');
  assertEquals(await session.collection('new'), 'not-found');
  assertEquals(await calendar.changes(token), { kind: 'invalid-token' });
});

Deno.test('a path that arrives while the request waits is found', async () => {
  await using both = await pair();
  const { facade, phone, entry } = both;
  const entries = [entry, newEntry('new')];
  const next = await withCollections(phone, entries);
  await addToHome(both.home, [entries[1]], [next]);
  facade.store.setCatchUp(asking(async () => {
    await importRevisions(facade.store, await both.home.held());
    await facade.store.write((db) =>
      Promise.resolve(facade.store.commit(() => {
        storeDevice(db, next.record, null);
      }))
    );
    return true;
  }));
  assertEquals((await open(facade, phone, 'new')).props, propsNamed('new'));
});
