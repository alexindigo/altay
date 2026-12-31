// People, devices and calendars in the store: who has access afterwards, and what the Facade is told.
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
} from '@std/assert';
import { Refusal } from '#altay/admin/refusal.ts';
import type { ErrorCode, FieldName } from '#altay/admin/types.ts';
import { newId } from '#altay/crypto/ids.ts';
import {
  accessOf,
  calendarContents,
  changeCollection,
  createCollection,
  describeCollection,
  listCollections,
  newPath,
  removeCollection,
  replaceKey,
  share,
  stopSharing,
  viewCollection,
  withoutProperties,
} from '#altay/store/admin/collections.ts';
import {
  deviceName,
  listDevices,
  myDevices,
  pendingRemovals,
  removeDevice,
  renameDevice,
  viewDevice,
  viewMyDevice,
} from '#altay/store/admin/devices.ts';
import {
  addFirstAdmin,
  addMember,
  changePerson,
  listPeople,
  removePerson,
  viewPerson,
} from '#altay/store/admin/people.ts';
import { rows } from '#altay/store/database.ts';
import {
  dump,
  etagOf,
  event,
  listOf,
  loseProps,
  propsNamed,
  requireConsistent,
} from '../store/setup.ts';
import {
  collectionNamed,
  family,
  gadget,
  keyringOf,
  logOf,
  openNamed,
  seenBy,
  signIn,
} from './family.ts';

async function refused(
  work: () => Promise<unknown>,
  code: ErrorCode,
  field?: FieldName,
): Promise<void> {
  const error = await assertRejects(work, Refusal);
  assertEquals([error.code, error.field], [code, field]);
}

const COLOR = '#108176';

Deno.test('a new person has a calendar and an address book, and no access to others', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  const people = await node.read(listPeople);
  assertEquals(people, [
    {
      id: mara,
      name: 'Mara Vale',
      username: 'mara',
      role: 'admin',
      devices: 0,
    },
    { id: jun, name: 'Jun Vale', username: 'jun', role: 'member', devices: 0 },
  ]);
  const phone = await gadget(node, jun, 'jun');
  const own = { "Jun's calendar": 'write', "Jun's contacts": 'write' };
  assertEquals(await seenBy(node, phone), own);
  const rows = await node.store.read((db) => accessOf(db, jun));
  assertEquals(rows.map(({ id: _, ...rest }) => rest), [
    {
      name: "Jun's calendar",
      color: '#226cd3',
      contents: ['events'],
      access: 'write',
      owned: true,
    },
    {
      name: "Jun's contacts",
      color: '#b96b16',
      contents: ['contacts'],
      access: 'write',
      owned: true,
    },
  ]);
  const view = await node.store.read((db) => viewCollection(db, shared));
  assertEquals(view.shares, []);
  assertEquals(view.owner, { id: mara, name: 'Mara Vale', username: 'mara' });
});

Deno.test('one admin, and no username twice', async () => {
  const { node } = await family();
  await using _ = node;
  const account = { name: 'Eve', username: 'eve', password: 'x' };
  const calendar = { name: 'Eve', color: COLOR };
  const before = await dump(node);
  await refused(
    () => addFirstAdmin(node.store, account, calendar),
    'setup_done',
  );
  const twice = { ...account, username: 'J\uff35N' };
  await refused(
    () => addMember(node.store, twice),
    'username_taken',
    'username',
  );
  assertEquals(await dump(node), before);
});

Deno.test('sharing is for all devices of a person, now and later', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  const first = await gadget(node, jun, 'jun');
  const own = { "Jun's calendar": 'write', "Jun's contacts": 'write' };
  await share(node.store, shared, jun, 'read');
  assertEquals(await seenBy(node, first), { Family: 'read', ...own });
  const second = await gadget(node, jun, 'jun');
  assertEquals(await seenBy(node, second), { Family: 'read', ...own });
  const denied = await openNamed(node, second, 'Family');
  assertEquals((await denied.put('x', event('u'), {})).kind, 'read-only');
  await share(node.store, shared, jun, 'write');
  const allowed = await openNamed(node, first, 'Family');
  assertEquals((await allowed.put('x', event('u'), {})).kind, 'ok');
  await stopSharing(node.store, shared, jun);
  for (const one of [first, second]) {
    assertEquals(await seenBy(node, one), own);
  }
  await refused(() => stopSharing(node.store, shared, jun), 'not_found');
  await refused(() => share(node.store, shared, mara, 'read'), 'is_owner');
  await refused(() => stopSharing(node.store, shared, mara), 'is_owner');
  await refused(() => share(node.store, shared, newId(), 'read'), 'not_found');
  await refused(() => share(node.store, newId(), jun, 'read'), 'not_found');
});

Deno.test('only the devices concerned get a new record, in the order of 8.3', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  await node.pair();
  const hers = await gadget(node, mara, 'mara');
  const his = await gadget(node, jun, 'jun');
  await share(node.store, shared, jun, 'read');
  await replaceKey(node.store, shared);
  const created = await createCollection(node.store, {
    name: 'Errands',
    color: COLOR,
    contents: 'tasks',
    owner: jun,
  });
  await share(node.store, shared, jun, 'read'); // nothing changes
  await removeCollection(node.store, shared);
  await removeDevice(node.store, his.id);
  const both = [`device ${hers.id}`, `device ${his.id}`].sort();
  assertEquals(await logOf(node), [
    `device ${hers.id}`,
    `device ${his.id}`,
    `device ${his.id}`,
    ...both,
    `key-ready ${shared}`,
    'props',
    `device ${his.id}`,
    `collection-removed ${shared}`,
    ...both,
    `device-removed ${his.id}`,
  ]);
  assertNotEquals(created, shared);
});

Deno.test('a new key is used for what comes later, and every device has both', async () => {
  const { node, mara, shared } = await family();
  await using _ = node;
  const phone = await gadget(node, mara, 'mara');
  const calendar = await openNamed(node, phone, 'Family');
  etagOf(await calendar.put('old', event('old'), {}));
  await replaceKey(node.store, shared);
  etagOf(await calendar.put('new', event('new'), {}));
  const keys = await node.read((db) =>
    rows<{ key: string }>(
      db,
      "SELECT key FROM revisions WHERE collection = ? AND kind = 'item' ORDER BY id",
      shared,
    ).map(({ key }) => key)
  );
  const entry = (await keyringOf(node, phone.id)).collections
    .find(({ id }) => id === shared)!;
  assertEquals(entry.seals.map(({ key }) => key), keys);
  const items = await calendar.get(['old', 'new']);
  assertEquals(items.map((item) => item?.uid), ['old', 'new']);
  const later = await gadget(node, mara, 'mara');
  const again = await openNamed(node, later, 'Family');
  assertEquals((await again.get(['old']))[0]?.uid, 'old');
  await refused(() => replaceKey(node.store, newId()), 'not_found');
});

Deno.test('a calendar gets another name and color, and nothing else changes', async () => {
  const { node, mara, shared } = await family();
  await using _ = node;
  const phone = await gadget(node, mara, 'mara');
  const before = await openNamed(node, phone, 'Family');
  await before.setProps({ order: 3 });
  await changeCollection(node.store, shared, { name: 'Weekends' });
  await changeCollection(node.store, shared, { color: COLOR });
  await changeCollection(node.store, shared, {});
  const after = await openNamed(node, phone, 'Weekends');
  assertEquals(after.path, before.path);
  assertEquals(after.props, {
    ...before.props,
    order: 3,
    displayName: 'Weekends',
    color: COLOR,
  });
  await refused(
    () => changeCollection(node.store, newId(), { name: 'x' }),
    'not_found',
  );
});

Deno.test('a calendar that has lost its name gets a new one, and is there again', async () => {
  const { node, mara, shared } = await family();
  await using _ = node;
  const phone = await gadget(node, mara, 'mara');
  await (await openNamed(node, phone, 'Family')).put('x', event('u'), {});
  const lost = () => node.store.read(withoutProperties);
  assertEquals(await lost(), []);
  loseProps(node.store, shared);
  const [one, ...more] = await lost();
  assertEquals([one.id, one.contents, more], [shared, ['events'], []]);
  // Without a change nothing is made up.
  await changeCollection(node.store, shared, {});
  assertEquals((await lost()).length, 1);
  await changeCollection(node.store, shared, {
    name: 'Weekends',
    color: COLOR,
  });
  assertEquals(await lost(), []);
  const again = await openNamed(node, phone, 'Weekends');
  assertEquals([again.path, again.props.color], [one.name, COLOR]);
  assertEquals((await listOf(again)).items.length, 1);
});

Deno.test('what is made in the pages has one kind of contents', async () => {
  const { node, mara } = await family();
  await using _ = node;
  const make = (contents: 'events' | 'tasks' | 'contacts') =>
    createCollection(node.store, {
      name: contents,
      color: COLOR,
      contents,
      owner: mara,
    });
  const ids = [
    await make('tasks'),
    await make('contacts'),
    await make('events'),
  ];
  const refs = await node.store.read((db) =>
    Promise.all(ids.map((id) => describeCollection(db, id)))
  );
  assertEquals(refs.map((ref) => ref?.contents), [
    ['tasks'],
    ['contacts'],
    ['events'],
  ]);
  const phone = await gadget(node, mara, 'mara');
  const tasks = await openNamed(node, phone, 'tasks');
  assertEquals(tasks.props.components, ['VTODO']);
  assertEquals((await openNamed(node, phone, 'contacts')).type, 'contacts');
  const list = await node.store.read(listCollections);
  assertEquals(list.map(({ name }) => name), [
    'events',
    'Family',
    'tasks',
    'contacts',
    "Mara's contacts",
    "Jun's calendar",
    "Jun's contacts",
  ]);
  await refused(
    () =>
      createCollection(node.store, {
        name: 'x',
        color: COLOR,
        contents: 'events',
        owner: newId(),
      }),
    'invalid',
    'owner',
  );
});

Deno.test('a calendar that an app made for several kinds says all of them', async () => {
  const { node, mara } = await family();
  await using _ = node;
  const session = await signIn(node, await gadget(node, mara, 'mara'));
  const make = async (name: string, components: string[]) => {
    const props = { ...propsNamed(name), components };
    const result = await session.create('calendar', name, props);
    assertEquals(result.kind, 'ok');
  };
  await make('all', ['VEVENT', 'VTODO', 'VJOURNAL']);
  await make('two', ['VTODO', 'VEVENT']);
  await make('notes', ['VJOURNAL']);
  const list = await node.store.read(listCollections);
  const own = list.filter(({ owner }) => owner.id === mara);
  assertEquals(own.map(({ name, contents }) => [name, contents]), [
    ['all', ['events', 'tasks', 'notes']],
    ['Family', ['events']],
    ['two', ['events', 'tasks']],
    ['notes', ['notes']],
    ["Mara's contacts", ['contacts']],
  ]);
  // As after a restore, while its properties are still at the Facade.
  assertEquals(calendarContents([]), ['events']);
});

Deno.test('a removed calendar is gone for everyone, and Home can still name it', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  const phones = [
    await gadget(node, mara, 'mara'),
    await gadget(node, jun, 'jun'),
  ];
  await share(node.store, shared, jun, 'write');
  await changeCollection(node.store, shared, { name: 'Weekends' });
  await removeCollection(node.store, shared);
  for (const phone of phones) {
    assert(!('Weekends' in await seenBy(node, phone)));
    const { collections } = await keyringOf(node, phone.id);
    assert(collections.every(({ id }) => id !== shared));
  }
  const ref = await node.store.read((db) => describeCollection(db, shared));
  assertEquals(ref?.name, 'Weekends');
  await refused(() => removeCollection(node.store, shared), 'not_found');
  await refused(() => share(node.store, shared, jun, 'read'), 'not_found');
  await requireConsistent(node);
});

Deno.test('a removed device is out at once, and shown until the Facade knows', async () => {
  const { node, mara, jun } = await family();
  await using _ = node;
  await node.pair();
  const phone = await gadget(node, jun, 'jun', 'iphone');
  const other = await gadget(node, mara, 'mara');
  await removeDevice(node.store, phone.id);
  assertEquals(await node.vault.unlock('jun', phone.password), null);
  await signIn(node, other);
  const removal = {
    device: phone.id,
    name: "Jun's iPhone",
    person: { id: jun, name: 'Jun Vale', username: 'jun' },
    removedAt: node.clock.time,
    again: false,
  };
  assertEquals(await node.read(pendingRemovals), [removal]);
  await refused(() => removeDevice(node.store, phone.id), 'not_found');
  await node.confirm();
  assertEquals(await node.read(pendingRemovals), []);
  // What is confirmed is also forgotten.
  await removeDevice(node.store, other.id);
  const left = await node.read((db) => rows(db, 'SELECT * FROM removals'));
  assertEquals(left.length, 1);
});

Deno.test('without a Facade no removal is pending', async () => {
  const { node, jun } = await family();
  await using _ = node;
  const phone = await gadget(node, jun, 'jun');
  await removeDevice(node.store, phone.id);
  assertEquals(await node.read(pendingRemovals), []);
});

Deno.test('devices have names that can be told apart', async () => {
  const { node, jun } = await family();
  await using _ = node;
  await gadget(node, jun, 'jun', 'iphone');
  await gadget(node, jun, 'jun', 'iphone');
  const last = await gadget(node, jun, 'jun', 'mac', 'Studio');
  const names = (await node.read(listDevices)).map(({ name }) => name);
  assertEquals(names, ["Jun's iPhone", "Jun's iPhone 2", 'Studio']);
  await renameDevice(node.store, last.id, 'Desk');
  const view = await node.store.read((db) => viewDevice(db, last.id));
  assertEquals([view.name, view.kind, view.lastSeen], ['Desk', 'mac', null]);
  assertEquals(view.collections.length, 2);
  await refused(() => renameDevice(node.store, newId(), 'x'), 'not_found');
  assertEquals(
    deviceName('Jun', 'mac', ["Jun's Mac", "Jun's Mac 2"]),
    "Jun's Mac 3",
  );
});

Deno.test('a member sees only their own devices, without other names', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  await share(node.store, shared, jun, 'read');
  const hers = await gadget(node, mara, 'mara');
  const his = await gadget(node, jun, 'jun');
  const list = await node.read((db) => myDevices(db, jun));
  assertEquals(list.map(({ id }) => id), [his.id]);
  const view = await node.store.read((db) => viewMyDevice(db, jun, his.id));
  const text = JSON.stringify([list, view]);
  for (const secret of [mara, hers.id, 'mara', 'Mara']) {
    assert(!text.includes(secret));
  }
  await refused(
    () => node.store.read((db) => viewMyDevice(db, jun, hers.id)),
    'not_found',
  );
});

Deno.test('a new name of a person, and a new password that ends sessions', async () => {
  const { node, jun } = await family();
  await using _ = node;
  await node.sql("INSERT INTO sessions VALUES ('a', 'a', ?, 'x', 1)", jun);
  await node.sql("INSERT INTO sessions VALUES ('b', 'b', ?, 'x', 1)", jun);
  const sessions = () =>
    node.read((db) =>
      rows<{ id: string }>(db, 'SELECT id FROM sessions').map(({ id }) => id)
    );
  await changePerson(node.store, jun, { name: 'Juniper' });
  assertEquals(await sessions(), ['a', 'b']);
  const old = { password: 'hash of jun', session: 'b' };
  await changePerson(node.store, jun, { password: 'new' }, old);
  assertEquals(await sessions(), ['b']);
  await refused(
    () => changePerson(node.store, jun, { password: 'x' }, old),
    'bad_password',
    'current',
  );
  await changePerson(node.store, jun, { password: 'newer' });
  assertEquals(await sessions(), []);
  const view = await node.store.read((db) => viewPerson(db, jun));
  assertEquals([view.name, view.username, view.hasPassword], [
    'Juniper',
    'jun',
    true,
  ]);
  await refused(() => changePerson(node.store, newId(), {}), 'not_found');
});

Deno.test('a removed person leaves nothing, except what was handed over', async () => {
  const { node, mara, jun } = await family();
  await using _ = node;
  await node.pair();
  const nina = await addMember(
    node.store,
    { name: 'Nina', username: 'nina', password: null },
  );
  const calendar = await collectionNamed(node, "Jun's calendar");
  const contacts = await collectionNamed(node, "Jun's contacts");
  await share(node.store, calendar, nina, 'read');
  await share(node.store, contacts, nina, 'write');
  const his = await gadget(node, jun, 'jun');
  const hers = await gadget(node, mara, 'mara');
  const ninas = await gadget(node, nina, 'nina');
  await (await openNamed(node, his, "Jun's calendar"))
    .put('x', event('u', 'kept'), {});
  const view = await node.store.read((db) => viewPerson(db, jun));
  assertEquals(
    view.owned.map(({ name, shares }) => [name, shares.map((s) => s.access)]),
    [["Jun's calendar", ['read']], ["Jun's contacts", ['write']]],
  );

  const handOver = [{ collection: calendar, owner: mara }];
  await removePerson(node.store, jun, { handOver });
  assertEquals(await node.vault.unlock('jun', his.password), null);
  assertEquals(await seenBy(node, hers), {
    Family: 'write',
    "Jun's calendar": 'write',
    "Mara's contacts": 'write',
  });
  assertEquals(await seenBy(node, ninas), {
    "Jun's calendar": 'read',
    "Nina's calendar": 'write',
    "Nina's contacts": 'write',
  });
  const kept = await openNamed(node, ninas, "Jun's calendar");
  assertEquals((await kept.get(['x']))[0]?.uid, 'u');
  const [removal] = await node.read(pendingRemovals);
  assertEquals(removal.person.username, 'jun');
  await refused(
    () => node.store.read((db) => viewPerson(db, jun)),
    'not_found',
  );
  // The username is free again, for someone who gets nothing of the old one.
  const other = await addMember(
    node.store,
    { name: 'Jun', username: 'jun', password: null },
  );
  const fresh = await node.store.read((db) => accessOf(db, other));
  assert(fresh.every(({ id }) => id !== calendar && id !== contacts));
  await requireConsistent(node);
});

Deno.test('a removal that is not possible changes nothing', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  const own = await collectionNamed(node, "Jun's calendar");
  const before = await dump(node);
  const wrong = [
    [{ collection: shared, owner: mara }],
    [{ collection: own, owner: jun }],
    [{ collection: own, owner: newId() }],
    [{ collection: newId(), owner: mara }],
    [{ collection: own, owner: mara }, { collection: own, owner: mara }],
  ];
  for (const handOver of wrong) {
    await refused(
      () => removePerson(node.store, jun, { handOver }),
      'invalid',
      'handOver',
    );
  }
  const none = { handOver: [] };
  await refused(() => removePerson(node.store, mara, none), 'last_admin');
  await refused(() => removePerson(node.store, newId(), none), 'not_found');
  assertEquals(await dump(node), before);
});

Deno.test('paths are readable and never the same', () => {
  assertMatch(
    newPath('Caf\u00e9 & Work!', 'calendar'),
    /^cafe-work-[a-z2-7]{8}$/,
  );
  assertMatch(newPath('\u5bb6\u65cf', 'contacts'), /^contacts-[a-z2-7]{8}$/);
  assertMatch(newPath('x'.repeat(200), 'calendar'), /^x{40}-[a-z2-7]{8}$/);
  assertNotEquals(newPath('a', 'calendar'), newPath('a', 'calendar'));
});
