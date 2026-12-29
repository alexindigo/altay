// What the administration needs from the rest of the store.
import { assertEquals } from '@std/assert';
import type { Id } from '#altay/contract/ids.ts';
import { grantToOwner, ownerOf, writeAccess } from '#altay/store/access.ts';
import { rows } from '#altay/store/database.ts';
import {
  addToHome,
  login,
  newPhone,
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
