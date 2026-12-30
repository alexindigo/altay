// When a device or a browser was here last: known at once, and on the disk only with a real change.
import { assert, assertEquals, assertRejects, assertThrows } from '@std/assert';
import { Refusal } from '#altay/admin/refusal.ts';
import { NotNowError } from '#altay/contract/vault.ts';
import { replaceDevice } from '#altay/store/admin/devices.ts';
import { writeAccess } from '#altay/store/access.ts';
import { type Database, row, run } from '#altay/store/database.ts';
import { isUseDue, USE_STEP_MS } from '#altay/store/last-use.ts';
import type { Reserve } from '#altay/store/reserve.ts';
import {
  login,
  type NodeOptions,
  type Phone,
  single,
  type TestNode,
  USER,
} from './setup.ts';

/** A phone that the pages know. */
async function knownPhone(
  options: NodeOptions = {},
): Promise<{ node: TestNode; phone: Phone }> {
  const { node, phone } = await single(options);
  const { account, record } = phone;
  const accounts = [{ id: account, username: 'zoe' }];
  await writeAccess(node.store, { accounts });
  await node.sql(
    "INSERT INTO people VALUES (?, 1, 'Zoe', 'zoe', 'member', NULL)",
    account,
  );
  await node.sql(
    "INSERT INTO device_details VALUES (?, ?, 'Phone', 'davx5', NULL)",
    record.device,
    account,
  );
  return { node, phone };
}

const timeIn = (column: string) => (db: Database) =>
  row<{ time: number | null }>(
    db,
    `SELECT ${column} AS time FROM device_details`,
  )!.time;
const known = (node: TestNode) => node.read(timeIn('last_use(device, seen)'));
const onDisk = (node: TestNode) => node.read(timeIn('seen'));

const change = (node: TestNode) =>
  node.sql("UPDATE device_details SET name = 'Other phone'");

Deno.test('a time is noted again after a minute, or when the clock was set back', () => {
  const now = 10 * USE_STEP_MS;
  assert(isUseDue(null, now));
  assert(isUseDue(now - USE_STEP_MS, now));
  assert(!isUseDue(now - USE_STEP_MS + 1, now));
  assert(!isUseDue(now, now));
  assert(isUseDue(now + 1, now));
});

Deno.test('a device is seen when it asks, and at most once a minute', async () => {
  const { node, phone } = await knownPhone();
  await using _ = node;
  const begin = node.clock.time;
  assertEquals(await known(node), null);
  await login(node, phone);
  assertEquals(await known(node), begin);
  node.clock.tick(USE_STEP_MS - 1);
  await login(node, phone);
  assertEquals(await known(node), begin);
  node.clock.tick(1);
  await login(node, phone);
  assertEquals(await known(node), begin + USE_STEP_MS);
  // The same counts from the time on the disk.
  await change(node);
  assertEquals(await onDisk(node), begin + USE_STEP_MS);
  node.clock.tick(USE_STEP_MS - 1);
  await login(node, phone);
  assertEquals(await known(node), begin + USE_STEP_MS);
  // A clock that was set back must not stop it.
  node.clock.tick(-10 * USE_STEP_MS);
  await login(node, phone);
  assertEquals(await known(node), node.clock.time);
});

Deno.test('the first time is on the disk before the device gets in, and only the first', async () => {
  const { node, phone } = await knownPhone();
  await using _ = node;
  const begin = node.clock.time;
  await login(node, phone);
  assertEquals(await onDisk(node), begin);
  assert(node.store.lastUse.isEmpty);
  for (let i = 0; i < 3; i++) {
    node.clock.tick(USE_STEP_MS);
    await login(node, phone);
    assertEquals(await onDisk(node), begin);
  }
  assertEquals(await known(node), node.clock.time);
});

Deno.test('the first time does not wait for the turn of another write', async () => {
  const { node, phone } = await knownPhone();
  await using _ = node;
  const end = Promise.withResolvers<void>();
  const writing = node.store.write(() => end.promise);
  // Only so that a login that waits is seen, and does not wait for ever.
  let isLate = false;
  const patience = setTimeout(() => {
    isLate = true;
    end.resolve();
  }, 10_000);
  try {
    await login(node, phone);
    assertEquals([isLate, await onDisk(node)], [false, node.clock.time]);
  } finally {
    clearTimeout(patience);
    end.resolve();
    await writing;
  }
});

Deno.test('a device that connects while its new password is made keeps the old one', async () => {
  const { node, phone } = await knownPhone();
  await using _ = node;
  const { store } = node;
  const { device } = phone.record;
  // The last moment before the change.
  const commit = store.commit.bind(store);
  store.commit = (change, options) => {
    store.commit = commit;
    assert(store.storeFirstUse(device));
    return commit(change, options);
  };
  const error = await assertRejects(
    () => replaceDevice(store, device, null),
    Refusal,
  );
  assertEquals(error.code, 'in_use');
  await login(node, phone);
});

Deno.test('a device that is replaced while it connects does not get in', async () => {
  const { node, phone } = await knownPhone();
  await using _ = node;
  const { store } = node;
  // Right after its password was found to be right.
  const read = store.read.bind(store);
  store.read = async (work) => {
    store.read = read;
    const found = await read(work);
    await replaceDevice(store, phone.record.device, null);
    return found;
  };
  assertEquals(await node.vault.unlock(USER, phone.password), null);
});

Deno.test('a first time that the disk has no room for does not count, and is tried again', async () => {
  let isFull = false;
  const reserve: Reserve = {
    refill: () => !isFull,
    release: () => false,
    hasRoom: () => !isFull,
  };
  const { node, phone } = await knownPhone({ reserve });
  await using _ = node;
  isFull = true;
  // The app gets 503 and comes again. It is not told that its password is wrong.
  await assertRejects(() => login(node, phone), NotNowError);
  assertEquals([await known(node), node.store.isFull()], [null, true]);
  isFull = false;
  await login(node, phone);
  assertEquals(await onDisk(node), node.clock.time);
});

Deno.test('nothing is noted of a device that the pages do not manage', async () => {
  const { node, phone } = await single();
  await using _ = node;
  await login(node, phone);
  assert(node.store.lastUse.isEmpty);
});

Deno.test('a change that fails leaves the time for the next one', async () => {
  const { node, phone } = await knownPhone();
  await using _ = node;
  const first = node.clock.time;
  await login(node, phone);
  node.clock.tick(USE_STEP_MS);
  const second = node.clock.time;
  await login(node, phone);
  await node.store.write((db) => {
    assertThrows(() =>
      node.store.commit(() => run(db, 'INSERT INTO nowhere VALUES (1)'))
    );
    return Promise.resolve();
  });
  assertEquals([await onDisk(node), await known(node)], [first, second]);
  await change(node);
  assertEquals([await onDisk(node), await known(node)], [second, second]);
  assert(node.store.lastUse.isEmpty);
});

Deno.test('on a full disk reading and deleting go on, and the end is no failure', async () => {
  let isFull = false;
  const reserve: Reserve = {
    refill: () => !isFull,
    release: () => false,
    hasRoom: () => !isFull,
  };
  const { node, phone } = await knownPhone({ reserve });
  await using _ = node;
  const first = node.clock.time;
  await login(node, phone);
  isFull = true;
  node.clock.tick(USE_STEP_MS);
  await login(node, phone);
  assertEquals(await known(node), node.clock.time);
  // The reserve is for deletions, and not for this.
  await node.store.write((db) => {
    const remove = () => run(db, 'DELETE FROM lost_devices');
    node.store.commit(remove, { urgent: true });
    return Promise.resolve();
  });
  assertEquals(await onDisk(node), first);
  await node.restart();
  assertEquals(await onDisk(node), first);
});
