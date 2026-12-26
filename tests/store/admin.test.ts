// What the administration needs from the rest of the store.
import { assert, assertEquals } from '@std/assert';
import type { Id } from '#altay/contract/ids.ts';
import { grantToOwner, ownerOf, writeAccess } from '#altay/store/access.ts';
import { rows } from '#altay/store/database.ts';
import { isSeenDue, noteSeen, SEEN_STEP_MS } from '#altay/store/admin/seen.ts';
import {
  addToHome,
  login,
  newPhone,
  type Phone,
  propsNamed,
  single,
  type TestNode,
} from './setup.ts';

async function addPerson(node: TestNode, id: Id, ord: number): Promise<void> {
  const username = `user${ord}`;
  await writeAccess(node.store, { accounts: [{ id, username }] });
  await node.sql(
    "INSERT INTO people VALUES (?, ?, 'Zoe', ?, 'member', NULL)",
    id,
    ord,
    username,
  );
}

async function describePhone(node: TestNode, phone: Phone): Promise<void> {
  await node.sql(
    "INSERT INTO device_details VALUES (?, ?, 'Phone', 'davx5', NULL)",
    phone.record.device,
    phone.account,
  );
}

const seenOf = (node: TestNode) =>
  node.read((db) =>
    rows<{ seen: number | null }>(db, 'SELECT seen FROM device_details')
      .map(({ seen }) => seen)
  );

Deno.test('who makes a calendar in an app owns it, and only the owner removes it for all', async () => {
  const { node, phone, entry } = await single();
  await using _ = node;
  const other = await newPhone([entry]);
  await addToHome(node, [], [other]);
  await addPerson(node, phone.account, 1);
  await addPerson(node, other.account, 2);
  const session = await login(node, phone);
  await session.create('calendar', 'mine', propsNamed('Mine'));
  const owners = await node.read((db) =>
    rows(db, 'SELECT person, access, owner FROM grants')
  );
  assertEquals(owners.map((one) => ({ ...one as object })), [
    { person: phone.account, access: 'write', owner: 1 },
  ]);
  await node.sql(
    "INSERT INTO grants VALUES (?, ?, 'write', 1)",
    entry.id,
    phone.account,
  );
  const guest = await login(node, other);
  assertEquals((await guest.removeCollection('work')).kind, 'ok');
  assertEquals(await guest.collections(), []);
  // Nobody else loses anything.
  assertEquals((await session.collections()).length, 2);
  assertEquals((await session.removeCollection('work')).kind, 'ok');
  assertEquals(await node.read((db) => ownerOf(db, entry.id)), null);
});

Deno.test('an account that the pages do not manage owns nothing', async () => {
  const { node, phone, entry } = await single();
  await using _ = node;
  await node.store.write((db) =>
    Promise.resolve(
      node.store.commit(() => grantToOwner(db, entry.id, phone.account)),
    )
  );
  assertEquals(await node.read((db) => ownerOf(db, entry.id)), null);
});

Deno.test('a device is seen when it asks, and at most once a minute', async () => {
  const { node, phone } = await single();
  await using _ = node;
  await addPerson(node, phone.account, 1);
  await login(node, phone);
  await describePhone(node, phone);
  const { device } = phone.record;
  const begin = node.clock.time;
  await login(node, phone);
  await node.store.write(() => Promise.resolve());
  assertEquals(await seenOf(node), [begin]);
  node.clock.tick(SEEN_STEP_MS - 1);
  assert(!await node.read((db) => isSeenDue(db, device, node.clock.time)));
  await noteSeen(node.store, device);
  assertEquals(await seenOf(node), [begin]);
  node.clock.tick(1);
  await noteSeen(node.store, device);
  assertEquals(await seenOf(node), [begin + SEEN_STEP_MS]);
  // A clock that was set back must not stop it.
  node.clock.tick(-10 * SEEN_STEP_MS);
  assert(await node.read((db) => isSeenDue(db, device, node.clock.time)));
});
