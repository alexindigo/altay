// Device passwords as the store uses them: what is remembered never decides.
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Cost } from '#altay/crypto/scrypt.ts';
import { randomBytes } from '#altay/crypto/bytes.ts';
import { removeDevice } from '#altay/store/admin/devices.ts';
import { saltOf } from '#altay/store/log.ts';
import { NotFilledError } from '#altay/store/vault.ts';
import { storeDevice, writeAccess } from '#altay/store/access.ts';
import { family, gadget, signIn } from '../admin/family.ts';
import { newPhone, pair, QUICK_LOGINS, TestNode, USER } from './setup.ts';

/** With the number of slow derivations so far. */
function counted() {
  let slow = 0;
  const { memory, phrase } = QUICK_LOGINS.costs;
  const costs = {
    memory,
    get phrase(): Cost {
      slow++;
      return phrase;
    },
  };
  return { logins: { ...QUICK_LOGINS, costs }, slow: () => slow };
}

Deno.test('a removed device is refused at once, also when its password is remembered', async () => {
  const { node, jun } = await family();
  await using _ = node;
  const phone = await gadget(node, jun, 'jun');
  await signIn(node, phone);
  await signIn(node, phone);
  await removeDevice(node.store, phone.id);
  assertEquals(await node.vault.unlock('jun', phone.password), null);
});

Deno.test('a password that a Facade did not know yet works as soon as the device has arrived', async () => {
  const { logins, slow } = counted();
  await using node = new TestNode({ logins });
  const phone = await newPhone([]);
  const unlock = () => node.vault.unlock(USER, phone.password, '192.0.2.1');
  for (let i = 0; i < 6; i++) assertEquals(await unlock(), null);
  await writeAccess(node.store, { devices: [phone] });
  assert(await unlock() !== null);
  assertEquals(slow(), 1);
});

Deno.test('what cannot be a password costs nothing', async () => {
  const { logins, slow } = counted();
  await using node = new TestNode({ logins });
  for (
    const typed of ['', 'secret', 'walnut candle oyster', 'a'.repeat(9999)]
  ) {
    assertEquals(await node.vault.unlock(USER, typed), null);
  }
  assertEquals(slow(), 0);
});

Deno.test('a new Facade derives nothing before it has the salt and is filled', async () => {
  const { logins, slow } = counted();
  await using facade = new TestNode({ role: 'facade', logins });
  const { password } = await newPhone([]);
  const refused = () =>
    assertRejects(() => facade.vault.unlock(USER, password), NotFilledError);
  assertEquals(facade.store.look(saltOf), null);
  await refused();
  await facade.sql('UPDATE node SET salt = ?', QUICK_LOGINS.salt);
  await refused();
  assertEquals(slow(), 0);
});

Deno.test('Home makes a salt once and keeps it, and every Home has its own', async () => {
  const { costs } = QUICK_LOGINS;
  const own = () => ({ costs, salt: randomBytes(32) });
  await using one = new TestNode({ logins: own() });
  await using two = new TestNode({ logins: own() });
  const salt = one.store.look(saltOf)!;
  assertEquals(salt.length, 32);
  assert(two.store.look(saltOf)!.join() !== salt.join());
  await one.restart();
  assertEquals(one.store.look(saltOf), salt);
});

Deno.test('the salt and the record of a device open nothing without the password', async () => {
  const both = await pair();
  await using _home = both.home;
  await using facade = both.facade;
  const phone = await newPhone([]);
  await facade.store.write((db) => {
    facade.store.commit(() => storeDevice(db, phone.record, null));
    return Promise.resolve();
  });
  const other = await newPhone([]);
  assertEquals(await facade.vault.unlock(USER, other.password), null);
  assertEquals(await facade.vault.unlock('other', phone.password), null);
  assert(await facade.vault.unlock(USER, phone.password) !== null);
});
