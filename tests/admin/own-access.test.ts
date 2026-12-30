// What happens when an app deletes a calendar: amendment 11 of the Home-Facade API.
import { assert, assertEquals, assertRejects } from '@std/assert';
import {
  listCollections,
  replaceKey,
  share,
  stopSharing,
  viewCollection,
} from '#altay/store/admin/collections.ts';
import {
  addMember,
  listPeople,
  removePerson,
} from '#altay/store/admin/people.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { event, requireConsistent } from '../store/setup.ts';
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

const OWN = { "Jun's calendar": 'write', "Jun's contacts": 'write' };

for (const access of ['read', 'write'] as const) {
  Deno.test(`someone who may ${access} it only ends their own access, on all their devices`, async () => {
    const { node, mara, jun, shared } = await family();
    await using _ = node;
    const nina = await addMember(
      node.store,
      { name: 'Nina', username: 'nina', password: null },
    );
    await node.pair();
    await share(node.store, shared, jun, access);
    await share(node.store, shared, nina, 'read');
    const his = [
      await gadget(node, jun, 'jun'),
      await gadget(node, jun, 'jun'),
    ];
    const hers = await gadget(node, mara, 'mara');
    const ninas = await gadget(node, nina, 'nina');
    const calendar = await openNamed(node, hers, 'Family');
    await calendar.put('x', event('u'), {});
    const before = (await logOf(node)).length;

    const session = await signIn(node, his[0]);
    const { path } = await openNamed(node, his[0], 'Family');
    assertEquals((await session.removeCollection(path)).kind, 'ok');
    for (const one of his) {
      assertEquals(await seenBy(node, one), OWN);
      const { collections } = await keyringOf(node, one.id);
      assert(collections.every(({ id }) => id !== shared));
    }
    assertEquals((await seenBy(node, hers)).Family, 'write');
    assertEquals((await seenBy(node, ninas)).Family, 'read');
    assertEquals((await calendar.get(['x']))[0]?.uid, 'u');
    const log = (await logOf(node)).slice(before);
    assertEquals(log, his.map(({ id }) => `device ${id}`).sort());
    // A device that is added later does not get it back.
    assertEquals(await seenBy(node, await gadget(node, jun, 'jun')), OWN);
    const view = await node.store.read((db) => viewCollection(db, shared));
    assertEquals(view.shares.map(({ person }) => person.name), ['Nina']);
    assertEquals((await session.removeCollection(path)).kind, 'not-found');
    await requireConsistent(node);
  });
}

Deno.test('the owner removes it for everyone', async () => {
  const { node, mara, jun, shared } = await family();
  await using _ = node;
  await share(node.store, shared, jun, 'write');
  const his = await gadget(node, jun, 'jun');
  const hers = await gadget(node, mara, 'mara');
  const { path } = await openNamed(node, hers, 'Family');
  const session = await signIn(node, hers);
  assertEquals((await session.removeCollection(path)).kind, 'ok');
  assertEquals(await seenBy(node, his), OWN);
  assertEquals(await seenBy(node, hers), { "Mara's contacts": 'write' });
  const left = await node.store.read(listCollections);
  assert(left.every(({ id }) => id !== shared));
});

Deno.test('access can be taken away on a full disk', async () => {
  let isFull = false;
  let left = 3;
  const { node, jun, shared } = await family({
    reserve: {
      refill: () => !isFull,
      release: () => left-- > 0,
      hasRoom: () => !isFull,
    },
  });
  await using _ = node;
  await share(node.store, shared, jun, 'write');
  const nina = await addMember(
    node.store,
    { name: 'Nina', username: 'nina', password: null },
  );
  await share(node.store, shared, nina, 'write');
  const ninas = await gadget(node, nina, 'nina');
  const his = await gadget(node, jun, 'jun');
  const { path } = await openNamed(node, his, 'Family');
  // A device that has never connected could not begin now.
  await signIn(node, ninas);
  const own = await collectionNamed(node, "Jun's calendar");
  isFull = true;
  const session = await signIn(node, his);
  assertEquals((await session.removeCollection(path)).kind, 'ok');
  assertEquals(await seenBy(node, his), OWN);
  await stopSharing(node.store, shared, nina);
  assert(!('Family' in await seenBy(node, ninas)));
  await assertRejects(
    () => replaceKey(node.store, own),
    StorageFullError,
  );
});

Deno.test('a person without devices can be removed on a full disk', async () => {
  let isFull = false;
  let left = 3;
  const { node, mara, jun } = await family({
    reserve: {
      refill: () => !isFull,
      release: () => left-- > 0,
      hasRoom: () => !isFull,
    },
  });
  await using _ = node;
  const handOver = [
    { collection: await collectionNamed(node, "Jun's calendar"), owner: mara },
    { collection: await collectionNamed(node, "Jun's contacts"), owner: mara },
  ];
  isFull = true;
  await removePerson(node.store, jun, { handOver });
  assertEquals((await node.read(listPeople)).length, 1);
});
