import { assert, assertEquals, assertRejects } from '@std/assert';
import { newId } from '#altay/crypto/ids.ts';
import { openKeyring } from '#altay/crypto/keyring.ts';
import {
  changeKeyrings,
  deviceById,
  rootsOf,
  storeDevice,
  writeAccess,
} from '#altay/store/access.ts';
import { rows } from '#altay/store/database.ts';
import { sealingKey } from '#altay/store/place.ts';
import {
  addToHome,
  closePair,
  dump,
  newEntry,
  newPhone,
  pair,
  single,
  TestNode,
  withCollections,
} from './setup.ts';

Deno.test('properties are logged before the records that give access', async () => {
  const both = await pair();
  const { home, entry } = both;
  const next = newEntry('next');
  const phone = await withCollections(both.phone, [entry, next]);
  await addToHome(home, [next], [phone]);
  const types = await home.read((db) =>
    rows<{ type: string }>(db, 'SELECT type FROM log ORDER BY seq DESC LIMIT 2')
      .map(({ type }) => type)
  );
  assertEquals(types, ['device', 'revision']);
  await closePair(both);
});

Deno.test('all records are stored, or none', async () => {
  const { node, entry } = await single();
  await using _ = node;
  const before = await dump(node);
  const next = newEntry('next');
  const twice = { ...newEntry('other'), path: 'work' };
  await assertRejects(() => addToHome(node, [next, twice], []));
  assertEquals(await dump(node), before);
  const account = { id: newId(), username: 'zoe' };
  await writeAccess(node.store, { accounts: [account] });
  await assertRejects(() => writeAccess(node.store, { accounts: [account] }));
  const { index, seals } = entry;
  const roots = await node.read((db) => rootsOf(db, entry.id));
  assertEquals(roots, { index, seals });
  assertEquals(await node.read((db) => rootsOf(db, newId())), null);
});

Deno.test('the record with the higher version counts, and a removed ID never returns', async () => {
  const { node, phone } = await single();
  await using _ = node;
  const next = await withCollections(phone, []);
  const store = (one: typeof phone) =>
    node.store.write((db) =>
      Promise.resolve(
        node.store.commit(() => storeDevice(db, one.record, one.unlock)),
      )
    );
  assert(await store(next));
  assert(!await store(phone));
  assert(!await store(next));
  const { device } = phone.record;
  const stored = await node.read((db) => deviceById(db, device)?.version);
  assertEquals(stored, 2);
  await node.sql('DELETE FROM devices');
  await node.sql("INSERT INTO removed VALUES (?, 'device')", device);
  await assertRejects(() => store(next), Error, 'removed');
});

Deno.test('only the keyrings that change get a new record', async () => {
  const { node, phone, entry } = await single();
  await using _ = node;
  const other = await newPhone([]);
  await writeAccess(node.store, { devices: [other] });
  await node.read(async (db) => {
    const changed = await changeKeyrings(
      db,
      ({ collections }) => collections.length > 0 ? [] : null,
    );
    assertEquals(changed.length, 1);
    const [{ record, unlock }] = changed;
    assertEquals([record.device, record.version], [phone.record.device, 2]);
    assertEquals((await openKeyring(unlock, record)).collections, []);
    assertEquals((await openKeyring(unlock, phone.record)).collections, [
      entry,
    ]);
  });
});

Deno.test('a Facade does not manage access', async () => {
  await using node = new TestNode({ role: 'facade' });
  await assertRejects(() => writeAccess(node.store, {}), Error, 'only Home');
});

Deno.test('a new key is used once every device has it', async () => {
  const { node, entry } = await single();
  await using _ = node;
  const [first] = entry.seals;
  const [second, third] = [{ ...first, key: newId() }, {
    ...first,
    key: newId(),
  }];
  const renewed = { ...entry, seals: [first, second, third] };
  const key = () => node.read((db) => sealingKey(db, renewed));
  assertEquals(await key(), first.key);
  await node.sql('INSERT INTO ready_keys VALUES (?, ?)', second.key, entry.id);
  assertEquals(await key(), second.key);
});
