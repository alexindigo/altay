// A collection that nobody has removed never looks removed to an app, or the app would delete it with all that is in it
// (Home-Facade API, amendment 38).
import { assertEquals, assertRejects } from '@std/assert';
import type { Id } from '#altay/contract/ids.ts';
import { NotNowError } from '#altay/contract/vault.ts';
import { StoreVault } from '#altay/store/vault.ts';
import {
  addToHome,
  event,
  listOf,
  loseProps,
  newEntry,
  newPhone,
  plainContent,
  TestNode,
  USER,
} from './setup.ts';

async function twoCalendars() {
  const node = new TestNode();
  const [work, family] = [newEntry('work'), newEntry('family')];
  const phone = await newPhone([work, family]);
  await addToHome(node, [work, family], [phone]);
  let told = 0;
  const vault = new StoreVault(node.store, plainContent, {
    onWithoutProperties: () => told++,
  });
  const session = (await vault.unlock(USER, phone.password))!;
  return { node, work, session, told: () => told };
}

const remove = (node: TestNode, id: Id) =>
  node.sql("INSERT INTO removed (id, kind) VALUES (?, 'collection')", id);

Deno.test('a calendar without properties is no answer now, and never gone', async () => {
  const { node, work, session, told } = await twoCalendars();
  await using _ = node;
  const open = await session.collection('work');
  if (typeof open === 'string' || 'kind' in open) throw new Error('not there');
  loseProps(node.store, work.id);
  await assertRejects(() => session.collection('work'), NotNowError);
  await assertRejects(() => session.collections(), NotNowError);
  // Also in the middle of a request.
  await assertRejects(() => open.list(), NotNowError);
  await assertRejects(() => open.put('x', event('u'), {}), NotNowError);
  assertEquals(told(), 1);
});

Deno.test('the other calendars go on', async () => {
  const { node, work, session } = await twoCalendars();
  await using _ = node;
  loseProps(node.store, work.id);
  const other = await session.collection('family');
  if (typeof other === 'string' || 'kind' in other) throw new Error('waits');
  assertEquals((await other.put('x', event('u'), {})).kind, 'ok');
  assertEquals((await listOf(other)).items.length, 1);
});

Deno.test('one that was removed is gone, also while the keyring still has it', async () => {
  const { node, work, session, told } = await twoCalendars();
  await using _ = node;
  loseProps(node.store, work.id);
  await remove(node, work.id);
  assertEquals(await session.collection('work'), 'not-found');
  const left = await session.collections();
  assertEquals(left.map(({ path }) => path), ['family']);
  assertEquals(told(), 0);
});
